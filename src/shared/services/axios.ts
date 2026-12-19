import axios, { AxiosError, InternalAxiosRequestConfig } from 'axios';
import { SecureTokenStorage } from '@/core/services/secureStorage';

// Production API (HTTPS, behind Cloudflare + nginx). Each EAS build profile can point
// elsewhere with EXPO_PUBLIC_BASE_URL (see eas.json); there is no plain-HTTP fallback.
export const API_BASE_URL = (process.env.EXPO_PUBLIC_BASE_URL || 'https://fieldoperation.sidhahisab.com').replace(/\/$/, '');

export const api = axios.create({
  baseURL: API_BASE_URL,
  timeout: 30000,
  headers: {
    accept: 'application/json',
  },
});

// ─── Log redaction (dev only) ─────────────────────────────────────────────────
// Never print credentials or tokens, even in Metro output: screenshots and logcat get shared.

const SECRET_KEYS = ['authorization', 'password', 'currentpassword', 'newpassword', 'pin', 'otp', 'refreshtoken', 'accesstoken', 'token'];

function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object' && !(value instanceof FormData)) {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      out[key] = SECRET_KEYS.includes(key.toLowerCase()) ? '***' : redact(v);
    }
    return out;
  }
  return value;
}

function bodyForLog(data: unknown): unknown {
  if (data instanceof FormData) return '[multipart form data]';
  if (typeof data === 'string') {
    try { return redact(JSON.parse(data)); } catch { return '[text body]'; }
  }
  return redact(data);
}

api.interceptors.request.use(async (config) => {
  const token = await SecureTokenStorage.getItem('riderToken');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }

  if (__DEV__) {
    (config as any).metadata = { startTime: Date.now() };
    const method = (config.method ?? 'get').toUpperCase();
    console.log(`→ ${method} ${config.url ?? ''}`, {
      params: config.params,
      body: config.data ? bodyForLog(config.data) : undefined,
    });
  }
  return config;
});

// ─── Session handling ─────────────────────────────────────────────────────────

/** Why the driver was signed out without pressing Logout; shown once on the login screen. */
export type ForcedLogoutReason = 'session_invalidated' | 'session_expired';

let refreshPromise: Promise<string> | null = null;
let isLoggingOut = false;

/**
 * Signs the driver out after the server rejected the session. Runs once even when
 * several requests fail at the same time.
 */
async function forceLogout(reason: ForcedLogoutReason): Promise<void> {
  if (isLoggingOut) return;
  isLoggingOut = true;
  try {
    const { store } = require('@/store');
    const { logoutThunk } = require('@/features/auth/redux/authSlice');
    // logoutThunk deregisters push first (needs the token), then clears everything.
    await store.dispatch(logoutThunk({ reason }));
  } finally {
    isLoggingOut = false;
  }
}

async function executeTokenRefresh(): Promise<string> {
  if (refreshPromise) {
    return refreshPromise;
  }

  refreshPromise = (async () => {
    try {
      const refreshToken = await SecureTokenStorage.getItem('riderRefreshToken');
      if (!refreshToken) {
        throw new Error('No refresh token');
      }

      const base = (api.defaults.baseURL || API_BASE_URL).toString().replace(/\/$/, '');
      // Own timeout: a refresh that never answers must not leave every request waiting forever.
      const res = await axios.post(`${base}/api/v1/auth/refresh`, { refreshToken }, { timeout: 15000 });
      const newAccessToken: string | undefined = res.data?.accessToken;
      const newRefreshToken: string | undefined = res.data?.refreshToken;

      if (!newAccessToken) {
        throw new Error('Refresh response did not include an access token');
      }
      await SecureTokenStorage.setItem('riderToken', newAccessToken);
      if (newRefreshToken) {
        await SecureTokenStorage.setItem('riderRefreshToken', newRefreshToken);
      }
      return newAccessToken;
    } catch (refreshError: any) {
      // Sign out only when the server rejected the refresh token (backend answers 400/401/403).
      // No signal, timeouts and 5xx keep the session so the driver isn't logged out in the field.
      const status = refreshError?.response?.status;
      if (status === 400 || status === 401 || status === 403) {
        // Not awaited: logout makes its own API calls, which must not wait on this refresh.
        void forceLogout('session_expired');
      }
      throw refreshError;
    } finally {
      refreshPromise = null;
    }
  })();

  return refreshPromise;
}

/**
 * Refreshes the driver JWT using the stored refresh token, sharing a single
 * in-flight request with Axios 401 retries to avoid refresh token races.
 */
export async function refreshAccessToken(): Promise<string | null> {
  try {
    return await executeTokenRefresh();
  } catch {
    return null;
  }
}

api.interceptors.response.use(
  (response) => {
    if (__DEV__) {
      const { config } = response;
      const startTime = (config as any).metadata?.startTime;
      const timeMs = startTime ? Date.now() - startTime : '?';
      console.log(`← ${response.status} ${(config.method ?? 'get').toUpperCase()} ${config.url ?? ''} (${timeMs} ms)`);
    }
    return response;
  },
  async (error: AxiosError) => {
    const originalRequest = error.config as InternalAxiosRequestConfig & { _retry?: boolean; _suppressLog?: boolean };

    if (__DEV__ && !originalRequest?._suppressLog) {
      const status = error.response?.status ?? 'NETWORK_ERROR';
      console.log(`✕ ${status} ${(originalRequest?.method ?? 'get').toUpperCase()} ${originalRequest?.url ?? ''}`, bodyForLog(error.response?.data ?? error.message));
    }

    // Note: there is deliberately no offline queue here. A failed action is reported to the
    // screen as a failure (see shared/utils/apiError) so the driver retries it; proof, payment
    // and complete carry an Idempotency-Key, so that retry can't record anything twice.

    const isAuthEndpoint =
      originalRequest?.url?.includes('/auth/login') ||
      originalRequest?.url?.includes('/auth/refresh') ||
      originalRequest?.url?.includes('/auth/logout');

    // Single-device policy: another device logged in, so this session is over.
    const errorCode = (error.response?.data as any)?.details?.code;
    if (error.response?.status === 401 && errorCode === 'session_invalidated') {
      await forceLogout('session_invalidated');
      return Promise.reject(Object.assign(error, { _sessionInvalidated: true }));
    }

    if (error.response?.status === 401 && originalRequest && !originalRequest._retry && !isAuthEndpoint) {
      originalRequest._retry = true;
      try {
        const newAccessToken = await executeTokenRefresh();
        originalRequest.headers.Authorization = `Bearer ${newAccessToken}`;
        return api(originalRequest);
      } catch (refreshError: any) {
        return Promise.reject(refreshError);
      }
    }

    return Promise.reject(error);
  }
);

export default api;
