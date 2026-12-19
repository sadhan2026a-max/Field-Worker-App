/**
 * One place that turns any failed API call into a plain, serialisable object.
 *
 * Redux thunks return this through `rejectWithValue`, so `.unwrap()` in a screen
 * throws this object (not the raw AxiosError, whose `.response` is lost when
 * Redux serialises the error). Screens read `status`, `missingRequirements`, etc.
 *
 * The backend error body is `{ error: string, details?: {...} }`
 * (see ExceptionHandlingMiddleware on the API).
 */
export interface ApiErrorInfo {
  /** HTTP status, or undefined when no response came back (offline / timeout). */
  status?: number;
  /** Message that is safe to show to the driver. */
  message: string;
  /** True when the request never got a response (no signal, timeout, server down). */
  isNetworkError: boolean;
  /** Completion codes from POST /orders/{id}/complete, e.g. "photo", "checklist:<id>". */
  missingRequirements?: string[];
  /** OTP attempts left after a wrong code (400 from /verify-otp). */
  attemptsRemaining?: number;
  /** Backend error code from details.code, e.g. "session_invalidated". */
  code?: string;
}

const NETWORK_MESSAGE = 'No internet connection. Check your signal and try again.';

function isApiErrorInfo(value: any): value is ApiErrorInfo {
  return Boolean(value) && typeof value === 'object' && typeof value.message === 'string' && 'isNetworkError' in value;
}

export function toApiError(error: unknown, fallbackMessage = 'Something went wrong. Please try again.'): ApiErrorInfo {
  // Already normalised (e.g. the payload of a rejected thunk).
  if (isApiErrorInfo(error)) return error;

  const err = error as any;
  const response = err?.response;

  // Axios error with no response = the request never reached the server or timed out.
  if (err?.isAxiosError && !response) {
    return { message: NETWORK_MESSAGE, isNetworkError: true };
  }

  if (response) {
    const data = response.data ?? {};
    const details = data.details ?? {};
    const serverMessage =
      (typeof data.error === 'string' && data.error) ||
      (typeof data.message === 'string' && data.message) ||
      '';
    return {
      status: response.status,
      message: serverMessage || fallbackMessage,
      isNetworkError: false,
      missingRequirements: Array.isArray(details.missingRequirements) ? details.missingRequirements : undefined,
      attemptsRemaining: typeof details.attemptsRemaining === 'number' ? details.attemptsRemaining : undefined,
      code: typeof details.code === 'string' ? details.code : undefined,
    };
  }

  return { message: err?.message || fallbackMessage, isNetworkError: false };
}
