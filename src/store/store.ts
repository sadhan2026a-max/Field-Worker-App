import { combineReducers, configureStore, Middleware } from '@reduxjs/toolkit';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { authReducer } from '@/features/auth/redux/authSlice';
import { assignmentReducer } from '@/features/assignment/redux/assignmentSlice';
import { notificationReducer } from '@/features/notification/redux/notificationSlice';
import { walletReducer } from '@/features/wallet/redux/walletSlice';
import { reduxLoggerMiddleware } from '@/core/utils/logger';

const persistenceMiddleware: Middleware = (store) => (next) => (action) => {
  const result = next(action);
  const state = store.getState();
  // Save assignments AND workspaceSummary to AsyncStorage in the background whenever the assignment slice is mutated
  if (action && typeof action === 'object' && 'type' in action && typeof action.type === 'string' && action.type.startsWith('assignment/')) {
    if (state.assignment.isHydrated) {
      AsyncStorage.setItem('persisted_assignments', JSON.stringify(state.assignment.items)).catch(console.error);
      if (state.assignment.workspaceSummary) {
        AsyncStorage.setItem('persisted_workspace_summary', JSON.stringify(state.assignment.workspaceSummary)).catch(console.error);
      }
    }
  }

  if (action && typeof action === 'object' && 'type' in action && typeof action.type === 'string') {
    const actionType = action.type;
    const isCacheRemoval =
      actionType === 'assignment/markOrderCancelled' ||
      actionType === 'assignment/removeAssignment' ||
      actionType === 'assignment/releaseAssignment/fulfilled' ||
      actionType === 'assignment/releaseAssignment/rejected';

    if (isCacheRemoval) {
      const payload = (action as any).payload || {};
      const arg = (action as any).meta?.arg || {};
      const identity = typeof payload === 'string'
        ? { id: payload, code: payload }
        : {
            id: payload.orderId || payload.id || arg.id,
            offerId: payload.offerId || arg.offerId,
            code: payload.orderNumber || payload.code || arg.orderNumber,
          };
      const identifiers = new Set([identity.id, identity.offerId, identity.code].filter(Boolean));
      const currentItems = state.assignment.items;
      const stillPresent = currentItems.some((item: any) =>
        [item.id, item.offerId, item.code].some((value) => value && identifiers.has(value))
      );

      if (identifiers.size > 0 && !stillPresent) {
        const driverId = state.auth.driver?.id;
        void (async () => {
          try {
            const cached = await AsyncStorage.getItem('persisted_assignments');
            if (cached) {
              const assignments = JSON.parse(cached);
              if (Array.isArray(assignments)) {
                const remaining = assignments.filter((item: any) =>
                  ![item.id, item.offerId, item.code].some((value) => value && identifiers.has(value))
                );
                await AsyncStorage.setItem('persisted_assignments', JSON.stringify(remaining));
              }
            }

            if (driverId) {
              const historyKey = `lifetime_history_${driverId}`;
              const history = await AsyncStorage.getItem(historyKey);
              if (history) {
                const assignments = JSON.parse(history);
                if (Array.isArray(assignments)) {
                  const remaining = assignments.filter((item: any) =>
                    ![item.id, item.offerId, item.code].some((value) => value && identifiers.has(value))
                  );
                  await AsyncStorage.setItem(historyKey, JSON.stringify(remaining));
                }
              }
            }
          } catch (error) {
            console.warn('Failed to clear removed assignment cache:', error);
          }
        })();
      }
    }
  }
  return result;
};

const appReducer = combineReducers({
  auth: authReducer,
  assignment: assignmentReducer,
  notification: notificationReducer,
  wallet: walletReducer,
});

/**
 * On logout every slice goes back to its initial state, so the next driver on this phone
 * never sees the previous driver's orders, notifications, wallet or company branding.
 * The auth slice handles logout itself (it records why the driver was signed out), and
 * assignment.isHydrated is kept so the persistence middleware keeps working.
 */
// Each logout starts a new session. An order request started in an earlier session (tracked by the
// thunk's requestId) must not bring the previous driver's orders back when it finishes later.
let sessionEpoch = 0;
const requestEpochs = new Map<string, number>();

const rootReducer: typeof appReducer = (state, action) => {
  if (state && action.type === 'auth/logout/fulfilled') {
    sessionEpoch += 1;
    requestEpochs.clear();
    const wasHydrated = state.assignment?.isHydrated ?? false;
    const next = appReducer({ auth: state.auth } as any, action);
    return { ...next, assignment: { ...next.assignment, isHydrated: wasHydrated } };
  }
  const requestId: string | undefined = (action as any)?.meta?.requestId;
  if (requestId && typeof action.type === 'string' && action.type.startsWith('assignment/')) {
    if (action.type.endsWith('/pending')) {
      requestEpochs.set(requestId, sessionEpoch);
    } else if (action.type.endsWith('/fulfilled') || action.type.endsWith('/rejected')) {
      const startedIn = requestEpochs.get(requestId);
      requestEpochs.delete(requestId);
      // Started before the last logout: its result belongs to the previous driver.
      if (startedIn === undefined && sessionEpoch > 0) return state as ReturnType<typeof appReducer>;
      if (startedIn !== undefined && startedIn !== sessionEpoch) return state as ReturnType<typeof appReducer>;
    }
  }
  return appReducer(state, action);
};

export const store = configureStore({
  reducer: rootReducer,
  middleware: (getDefaultMiddleware) =>
    __DEV__
      ? getDefaultMiddleware().concat(persistenceMiddleware, reduxLoggerMiddleware)
      : getDefaultMiddleware().concat(persistenceMiddleware),
});

export type RootState = ReturnType<typeof store.getState>;
export type AppDispatch = typeof store.dispatch;
