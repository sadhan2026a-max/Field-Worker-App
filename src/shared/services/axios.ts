import AsyncStorage from '@react-native-async-storage/async-storage';
import axios, { AxiosError, InternalAxiosRequestConfig } from 'axios';
import { logger } from './logger';
import { SecureTokenStorage } from '@/core/services/secureStorage';

export const API_BASE_URL = (process.env.EXPO_PUBLIC_BASE_URL || 'http://161.97.89.175:5091').replace(/\/$/, '');

export const api = axios.create({
  baseURL: API_BASE_URL,
  timeout: 30000,
  headers: {
    accept: 'application/json',
  },
});

api.interceptors.request.use(async (config) => {
  const token = await SecureTokenStorage.getItem('riderToken');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }

  if (__DEV__) {
    const url = `${config.baseURL ?? ''}${config.url ?? ''}`;
    const method = (config.method ?? 'get').toUpperCase();
    (config as any).metadata = { startTime: Date.now() };

    const yellow = '\x1b[33m';
    const reset = '\x1b[0m';

    const logLines: string[] = [];
    logLines.push(`\n╔╣ Request ║ ${method}`);
    logLines.push(`║  ${url}`);
    logLines.push(`╚══════════════════════════════════════════════════════════════════════════════════════════╝`);

    if (config.headers) {
      logLines.push(`╔ Headers`);
      Object.entries(config.headers).forEach(([key, value]) => {
        if (typeof value !== 'undefined') logLines.push(`╟ ${key}: ${value}`);
      });
      logLines.push(`╚══════════════════════════════════════════════════════════════════════════════════════════╝`);
    }

    if (config.params && Object.keys(config.params).length > 0) {
      logLines.push(`╔ Params`);
      Object.entries(config.params).forEach(([key, value]) => {
        logLines.push(`╟ ${key}: ${value}`);
      });
      logLines.push(`╚══════════════════════════════════════════════════════════════════════════════════════════╝`);
    }

    if (config.data) {
      logLines.push(`╔ Body`);
      const bodyStr = JSON.stringify(config.data, null, 4);
      bodyStr.split('\n').forEach(line => logLines.push(`║    ${line}`));
      logLines.push(`╚══════════════════════════════════════════════════════════════════════════════════════════╝`);
    }

    console.log(logLines.map(line => `${yellow}${line}${reset}`).join('\n'));
  }

  return config;
});

let refreshPromise: Promise<string> | null = null;

async function clearSessionAndLogout(): Promise<void> {
  await SecureTokenStorage.multiRemove(['riderToken', 'riderRefreshToken', 'riderId']);
  const { store } = require('@/store');
  const { logoutThunk } = require('@/features/auth/redux/authSlice');
  store.dispatch(logoutThunk());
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
      const res = await axios.post(`${base}/api/v1/auth/refresh`, { refreshToken });
      const newAccessToken: string | undefined = res.data?.accessToken;
      const newRefreshToken: string | undefined = res.data?.refreshToken;

      if (newAccessToken) {
        await SecureTokenStorage.setItem('riderToken', newAccessToken);
      }
      if (newRefreshToken) {
        await SecureTokenStorage.setItem('riderRefreshToken', newRefreshToken);
      }

      if (!newAccessToken) {
        throw new Error('Refresh response did not include an access token');
      }
      return newAccessToken;
    } catch (refreshError: any) {
      const isNetworkErr =
        !refreshError?.response ||
        refreshError?.code === 'ECONNABORTED' ||
        refreshError?.message?.includes('Network Error');
      const isAuthRejection =
        refreshError?.response?.status === 401 ||
        refreshError?.response?.status === 403;

      if (!isNetworkErr && isAuthRejection) {
        await clearSessionAndLogout();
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
      const url = `${config.baseURL ?? ''}${config.url ?? ''}`;
      const method = (config.method ?? 'get').toUpperCase();
      const startTime = (config as any).metadata?.startTime;
      const timeMs = startTime ? Date.now() - startTime : '?';

      const green = '\x1b[32m';
      const reset = '\x1b[0m';

      const logLines: string[] = [];
      logLines.push(`\n╔╣ Response ║ ${method} ║ Status: ${response.status} ║ Time: ${timeMs} ms`);
      logLines.push(`║  ${url}`);
      logLines.push(`╚══════════════════════════════════════════════════════════════════════════════════════════╝`);

      if (response.data) {
        logLines.push(`╔ Body`);
        const bodyStr = JSON.stringify(response.data, null, 4);
        bodyStr.split('\n').forEach(line => logLines.push(`║    ${line}`));
        logLines.push(`╚══════════════════════════════════════════════════════════════════════════════════════════╝`);
      }

      console.log(logLines.map(line => `${green}${line}${reset}`).join('\n'));
    }
    return response;
  },
  async (error: AxiosError) => {
    const originalRequest = error.config as InternalAxiosRequestConfig & { _retry?: boolean; _suppressLog?: boolean };

    if (__DEV__ && !originalRequest?._suppressLog) {
      const failedUrl = `${originalRequest?.baseURL ?? ''}${originalRequest?.url ?? ''}`;
      const status = error.response?.status ?? 'NETWORK_ERROR';
      const method = (originalRequest?.method ?? 'get').toUpperCase();
      const startTime = (originalRequest as any)?.metadata?.startTime;
      const timeMs = startTime ? Date.now() - startTime : '?';

      const red = '\x1b[31m';
      const reset = '\x1b[0m';

      const logLines: string[] = [];
      logLines.push(`\n╔╣ Error ║ ${method} ║ Status: ${status} ║ Time: ${timeMs} ms`);
      logLines.push(`║  ${failedUrl}`);
      logLines.push(`╚══════════════════════════════════════════════════════════════════════════════════════════╝`);

      const errorData = error.response?.data ?? error.message;
      if (errorData) {
        logLines.push(`╔ Error Data`);
        const bodyStr = typeof errorData === 'string' ? errorData : JSON.stringify(errorData, null, 4);
        bodyStr.split('\n').forEach(line => logLines.push(`║    ${line}`));
        logLines.push(`╚══════════════════════════════════════════════════════════════════════════════════════════╝`);
      }

      console.log(logLines.map(line => `${red}${line}${reset}`).join('\n'));
    }


    const isModifyingRequest = ['post', 'put', 'patch', 'delete'].includes(originalRequest?.method?.toLowerCase() || '');
    const isReplay = (originalRequest as any)?._isReplay;
    const isNetworkError = !error.response; // No response usually means no internet or server down

    // We only want to queue assignment-related actions to avoid queuing things like login or fetch
    const isAssignmentAction = originalRequest?.url && (originalRequest.url.includes('/assignment') || originalRequest.url.includes('/order'));

    if (isNetworkError && isModifyingRequest && isAssignmentAction && !isReplay) {
      try {
        const { OfflineSyncService } = require('@/core/services/OfflineSyncService');
        const { logger } = require('@/core/utils/logger');

        let parsedData = originalRequest.data;
        if (typeof parsedData === 'string') {
          try { parsedData = JSON.parse(parsedData); } catch (e) { }
        }

        logger.info('network', `Network error on ${originalRequest.url}. Queuing for offline sync.`);

        await OfflineSyncService.enqueueAction({
          url: originalRequest.url || '',
          method: originalRequest.method || 'post',
          data: parsedData,
          headers: originalRequest.headers,
        });

        // Reject so UI/Redux knows request failed instead of fake-success silent loss
        return Promise.reject(error);
      } catch (e) {
        console.error('Failed to queue offline action', e);
      }
    }

    const isAuthEndpoint =
      originalRequest?.url?.includes('/auth/login') ||
      originalRequest?.url?.includes('/auth/refresh') ||
      originalRequest?.url?.includes('/auth/logout') ||
      originalRequest?.url?.includes('/device-tokens');

    // Handle single-device policy: another device logged in, force logout immediately
    const errorCode = (error.response?.data as any)?.details?.code;
    if (error.response?.status === 401 && errorCode === 'session_invalidated') {
      await clearSessionAndLogout();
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
