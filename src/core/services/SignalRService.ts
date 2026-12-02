import axios from 'axios';
import * as signalR from '@microsoft/signalr';
import { API_BASE_URL, refreshAccessToken } from '@/shared/services/axios';
import { SecureTokenStorage } from '@/core/services/secureStorage';
import { logger } from '@/core/utils/logger';

export type SignalROrderStatus =
  | 'offered'
  | 'accepted'
  | 'declined'
  | 'expired'
  | 'released'
  | 'reassigned'
  | 'cancelled'
  | 'completed';

export interface OrderUpdatedEvent {
  orderId: string;
  offerId: string | null;
  orderNumber: string;
  status: string;
}

export interface SignalRHandlers {
  onOrderUpdated: (event: OrderUpdatedEvent) => void;
  onSyncRequired: (reason: 'connected' | 'reconnected') => void;
}

const TOKEN_EXPIRY_BUFFER_MS = 30_000;
const RECONNECT_DELAYS_MS = [0, 2000, 5000, 10000, 20000, 30000];
const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/**
 * Custom SignalR HttpClient backed by Axios (XMLHttpRequest on React Native),
 * avoiding RN fetch() "TypeError: Network request failed" on /negotiate & polling.
 */
class AxiosSignalRHttpClient extends signalR.HttpClient {
  async send(request: signalR.HttpRequest): Promise<signalR.HttpResponse> {
    if (request.abortSignal?.aborted) {
      throw new signalR.AbortError();
    }
    if (!request.method) {
      throw new Error('No method defined.');
    }
    if (!request.url) {
      throw new Error('No url defined.');
    }

    const controller = new AbortController();
    const abortSignal = request.abortSignal;
    let onAbort: (() => void) | null = null;

    if (abortSignal) {
      onAbort = () => controller.abort();
      abortSignal.onabort = onAbort;
    }

    try {
      const headers: Record<string, string> = {
        ...(request.headers || {}),
      };

      if (request.content && !headers['Content-Type'] && !headers['content-type']) {
        headers['Content-Type'] =
          typeof request.content === 'string'
            ? 'text/plain;charset=UTF-8'
            : 'application/octet-stream';
      }

      const res = await axios.request({
        url: request.url,
        method: request.method,
        data: request.content || undefined,
        headers,
        timeout: request.timeout || 100_000,
        responseType: request.responseType === 'arraybuffer' ? 'arraybuffer' : 'text',
        transformResponse: [(data) => data],
        withCredentials: false,
        signal: controller.signal,
        validateStatus: () => true,
      });

      const content =
        request.responseType === 'arraybuffer'
          ? (res.data as ArrayBuffer)
          : typeof res.data === 'string'
            ? res.data
            : res.data == null
              ? ''
              : JSON.stringify(res.data);

      return new signalR.HttpResponse(res.status, res.statusText || '', content);
    } catch (err: any) {
      if (abortSignal?.aborted || axios.isCancel(err) || err?.name === 'CanceledError') {
        throw new signalR.AbortError();
      }
      if (err?.code === 'ECONNABORTED') {
        throw new signalR.TimeoutError(err?.message);
      }
      throw err;
    } finally {
      if (abortSignal && abortSignal.onabort === onAbort) {
        abortSignal.onabort = null;
      }
    }
  }
}

/** Routes SignalR internal logs without triggering full-screen RN LogBox console.error overlays. */
const signalRLogger: signalR.ILogger = {
  log(logLevel: signalR.LogLevel, message: string) {
    if (!__DEV__ && logLevel < signalR.LogLevel.Error) return;
    if (logLevel >= signalR.LogLevel.Warning) {
      logger.info('signalr', message);
    } else if (logLevel >= signalR.LogLevel.Information) {
      logger.debug('signalr', message);
    }
  },
};

/** Decodes base64url JWT payload safely across Hermes/RN environments. */
function decodeJwtExpMs(token: string): number | null {
  try {
    const parts = token.split('.');
    if (parts.length < 2) return null;
    const base64Url = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (base64Url.length % 4)) % 4;
    const padded = base64Url + '='.repeat(padLen);

    let jsonStr = '';
    if (typeof atob === 'function') {
      jsonStr = atob(padded);
    } else {
      let buffer = 0;
      let bits = 0;
      for (let i = 0; i < padded.length; i++) {
        const ch = padded[i];
        if (ch === '=') break;
        const val = BASE64_CHARS.indexOf(ch);
        if (val === -1) continue;
        buffer = (buffer << 6) | val;
        bits += 6;
        if (bits >= 8) {
          bits -= 8;
          jsonStr += String.fromCharCode((buffer >> bits) & 0xff);
        }
      }
    }

    const payload = JSON.parse(jsonStr);
    return typeof payload?.exp === 'number' ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

function isAuthDisconnectError(error: unknown): boolean {
  if (!error) return false;
  const anyErr = error as { statusCode?: number; message?: string };
  if (anyErr.statusCode === 401 || anyErr.statusCode === 403) return true;
  const msg = String(anyErr.message || error).toLowerCase();
  return msg.includes('401') || msg.includes('unauthorized') || msg.includes('forbidden');
}

function normalizeOrderUpdatedEvent(raw: any): OrderUpdatedEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const orderId = raw.orderId ?? raw.OrderId ?? raw.id ?? raw.Id;
  const status = raw.status ?? raw.Status;
  if (!orderId || !status) return null;

  const rawOfferId = raw.offerId ?? raw.OfferId ?? null;
  const orderNumber = String(raw.orderNumber ?? raw.OrderNumber ?? raw.code ?? orderId);

  return {
    orderId: String(orderId),
    offerId: rawOfferId ? String(rawOfferId) : null,
    orderNumber,
    status: String(status).trim().toLowerCase(),
  };
}

class DriverSignalRClient {
  private connection: signalR.HubConnection | null = null;
  private handlers: SignalRHandlers | null = null;
  private shouldBeConnected = false;
  private forceTokenRefresh = false;
  private connectInFlight: Promise<void> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryAttempt = 0;

  async start(handlers: SignalRHandlers): Promise<void> {
    this.handlers = handlers;
    this.shouldBeConnected = true;
    this.clearRetryTimer();

    if (this.connection) {
      const state = this.connection.state;
      if (state === signalR.HubConnectionState.Connected) {
        logger.debug('signalr', 'Driver hub already connected');
        return;
      }
      if (
        state === signalR.HubConnectionState.Connecting ||
        state === signalR.HubConnectionState.Reconnecting
      ) {
        return;
      }
    }

    await this.connectInternal();
  }

  async ensureConnected(): Promise<void> {
    if (!this.shouldBeConnected || !this.handlers) return;
    if (!this.connection || this.connection.state === signalR.HubConnectionState.Disconnected) {
      await this.connectInternal();
    }
  }

  async stop(): Promise<void> {
    this.shouldBeConnected = false;
    this.forceTokenRefresh = false;
    this.retryAttempt = 0;
    this.clearRetryTimer();

    const conn = this.connection;
    this.connection = null;
    this.handlers = null;

    if (conn) {
      try {
        await conn.stop();
        logger.info('signalr', 'Driver SignalR connection stopped');
      } catch (err) {
        logger.info('signalr', 'Error stopping SignalR connection', err);
      }
    }
  }

  getState(): signalR.HubConnectionState {
    return this.connection?.state ?? signalR.HubConnectionState.Disconnected;
  }

  private async getValidAccessToken(): Promise<string> {
    if (this.forceTokenRefresh) {
      this.forceTokenRefresh = false;
      const refreshed = await refreshAccessToken();
      if (refreshed) return refreshed;
    }

    const token = await SecureTokenStorage.getItem('riderToken');
    if (token) {
      const expMs = decodeJwtExpMs(token);
      if (expMs === null || expMs - Date.now() > TOKEN_EXPIRY_BUFFER_MS) {
        return token;
      }
    }

    const refreshed = await refreshAccessToken();
    return refreshed ?? token ?? '';
  }

  private buildConnection(): signalR.HubConnection {
    const hubUrl = `${API_BASE_URL}/hubs/driver`;

    const conn = new signalR.HubConnectionBuilder()
      .withUrl(hubUrl, {
        accessTokenFactory: () => this.getValidAccessToken(),
        httpClient: new AxiosSignalRHttpClient(),
        withCredentials: false,
      })
      .withAutomaticReconnect(RECONNECT_DELAYS_MS)
      .configureLogging(signalRLogger)
      .build();

    conn.on('OrderUpdated', (rawEvent: unknown) => {
      if (!this.shouldBeConnected || this.connection !== conn) return;
      const parsed = normalizeOrderUpdatedEvent(rawEvent);
      if (!parsed) {
        logger.warn('signalr', 'Received malformed OrderUpdated payload', rawEvent);
        return;
      }
      logger.info('signalr', 'OrderUpdated received', parsed);
      this.handlers?.onOrderUpdated(parsed);
    });

    conn.onreconnecting((err) => {
      logger.info('signalr', 'Driver hub reconnecting...', err?.message || err);
    });

    conn.onreconnected(() => {
      if (!this.shouldBeConnected || this.connection !== conn) return;
      this.retryAttempt = 0;
      logger.info('signalr', 'Driver hub reconnected — reloading assignments & orders');
      this.handlers?.onSyncRequired('reconnected');
    });

    conn.onclose(async (err) => {
      if (!this.shouldBeConnected || this.connection !== conn) return;
      logger.info('signalr', 'Driver hub closed unexpectedly', err?.message || err);
      await this.handleDisconnectAndScheduleRetry(err);
    });

    return conn;
  }

  private async connectInternal(): Promise<void> {
    if (this.connectInFlight) {
      return this.connectInFlight;
    }

    this.connectInFlight = (async () => {
      try {
        if (!this.shouldBeConnected) return;

        if (!this.connection) {
          this.connection = this.buildConnection();
        }

        const conn = this.connection;
        if (conn.state !== signalR.HubConnectionState.Disconnected) {
          return;
        }

        logger.info('signalr', `Connecting to ${API_BASE_URL}/hubs/driver`);
        await conn.start();

        if (!this.shouldBeConnected || this.connection !== conn) {
          await conn.stop().catch(() => {});
          return;
        }

        this.retryAttempt = 0;
        logger.info('signalr', 'Driver hub connected — reloading assignments & orders');
        this.handlers?.onSyncRequired('connected');
      } catch (err) {
        logger.info('signalr', 'Failed to start Driver hub', err);
        await this.handleDisconnectAndScheduleRetry(err);
      } finally {
        this.connectInFlight = null;
      }
    })();

    return this.connectInFlight;
  }

  private async handleDisconnectAndScheduleRetry(err: unknown): Promise<void> {
    if (!this.shouldBeConnected) return;

    if (isAuthDisconnectError(err)) {
      this.forceTokenRefresh = true;
      const newToken = await refreshAccessToken();
      if (!newToken) {
        const remainingRefresh = await SecureTokenStorage.getItem('riderRefreshToken');
        if (!remainingRefresh) {
          logger.info('signalr', 'Session expired or invalidated — halting SignalR retries');
          this.shouldBeConnected = false;
          return;
        }
      }
    }

    const token = await SecureTokenStorage.getItem('riderToken');
    const refreshToken = await SecureTokenStorage.getItem('riderRefreshToken');
    if (!token && !refreshToken) {
      this.shouldBeConnected = false;
      return;
    }

    this.scheduleRetry();
  }

  private scheduleRetry(): void {
    if (!this.shouldBeConnected || this.retryTimer) return;

    const delayMs = Math.min(30_000, 3_000 * Math.pow(2, this.retryAttempt));
    this.retryAttempt = Math.min(this.retryAttempt + 1, 4);

    logger.debug('signalr', `Scheduling SignalR reconnect in ${delayMs}ms`);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.shouldBeConnected) {
        this.connectInternal();
      }
    }, delayMs);
  }

  private clearRetryTimer(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }
}

export const SignalRService = new DriverSignalRClient();
