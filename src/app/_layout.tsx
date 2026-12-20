import { logger } from '@/core/utils/logger';
import { initAuth, selectDriver, selectIsLoading } from '@/features/auth/redux/authSlice';
import * as authService from '@/features/auth/api/authService';
import { store } from '@/store';
import { useAppDispatch, useAppSelector } from '@/store/hooks';
import { NotificationService, CHANNEL_NEW_ORDER, CHANNEL_CANCELLED } from '@/core/services/NotificationService';
import { SignalRService, OrderUpdatedEvent } from '@/core/services/SignalRService';
import * as Notifications from 'expo-notifications';
import { fetchAssignments, fetchWorkspaceSummary, fetchOrderCompletionRequirements, restoreAssignments, restoreWorkspaceSummary, setHydrated, fetchAssignmentById, showCancelledAlert, hideCancelledAlert, markOrderCancelled, removeAssignment, syncHistoryFromNotificationsThunk, addAssignment } from '@/features/assignment/redux/assignmentSlice';
import { fetchNotifications } from '@/features/notification/redux/notificationSlice';
import * as Haptics from 'expo-haptics';
import { Stack, router, useSegments, usePathname } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useState, Component, useRef } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import Toast from 'react-native-toast-message';
import { Provider } from 'react-redux';
import { useFonts } from 'expo-font';
import {
  Roboto_400Regular,
  Roboto_500Medium,
  Roboto_700Bold,
} from '@expo-google-fonts/roboto';
import FontAwesome from '@expo/vector-icons/FontAwesome';
import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import Ionicons from '@expo/vector-icons/Ionicons';
import * as SplashScreen from 'expo-splash-screen';
import { Text, View, ScrollView, StyleSheet, Animated, Easing, AppState, AppStateStatus, Platform, StatusBar as RNStatusBar, Vibration } from 'react-native';
import { colors, typography, FontSize, ThemeProvider, useTheme } from '@/core/theme';
import { TabletWrapper } from '@/shared/components/ui/TabletWrapper';
import { CancellationModal } from '@/shared/components/ui/CancellationModal';

// Prevent the splash screen from auto-hiding before asset loading is complete.
SplashScreen.preventAutoHideAsync();
logger.info('layout', '📦 _layout.tsx module loaded');

// ─── Error Boundary ───────────────────────────────────────────────────────────

interface ErrorBoundaryState { hasError: boolean; error: Error | null }

class RootErrorBoundary extends Component<{ children: React.ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    logger.error('ErrorBoundary', '💥 Uncaught render error', error);
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    logger.error('ErrorBoundary', 'componentDidCatch', { message: error.message, stack: error.stack, componentStack: info.componentStack });
  }

  private restart = () => {
    // Re-mount the app below this boundary and go to the home tab, so a crash on the
    // current screen does not happen again straight away.
    this.setState({ hasError: false, error: null });
    try { router.replace('/(tabs)'); } catch { /* router not ready yet */ }
  };

  render() {
    if (this.state.hasError) {
      return (
        <View style={errStyles.container}>
          <Text style={errStyles.title}>Something went wrong</Text>
          <Text style={errStyles.body}>
            The app hit a problem on this screen. Your saved work is kept. Tap below to continue.
          </Text>
          <Text style={errStyles.button} onPress={this.restart} accessibilityRole="button">
            Try again
          </Text>
          {__DEV__ && (
            <ScrollView style={errStyles.scroll}>
              <Text style={errStyles.message}>{this.state.error?.message}</Text>
              <Text style={errStyles.stack}>{this.state.error?.stack}</Text>
            </ScrollView>
          )}
        </View>
      );
    }
    return this.props.children;
  }
}

const errStyles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#FFFFFF', padding: 24, paddingTop: 80 },
  title: { color: '#111827', fontSize: 20, fontWeight: 'bold', marginBottom: 12 },
  body: { color: '#4B5563', fontSize: 15, lineHeight: 22, marginBottom: 24 },
  button: { color: '#FFFFFF', backgroundColor: '#2563EB', textAlign: 'center', paddingVertical: 14, borderRadius: 10, fontSize: 16, fontWeight: '600', overflow: 'hidden' },
  scroll: { flex: 1, marginTop: 24 },
  message: { color: '#B91C1C', fontSize: 13, marginBottom: 12 },
  stack: { color: '#6B7280', fontSize: 11, lineHeight: 18 },
});

// ─── Bootstrap component ──────────────────────────────────────────────────────

/** Dispatches initAuth once on mount to restore driver session from storage, and listens to session changes to route dynamically. */
function AppBootstrap({ children }: { children: React.ReactNode }) {
  const dispatch = useAppDispatch();
  const driver = useAppSelector(selectDriver);
  const isLoading = useAppSelector(selectIsLoading);
  const handledNotifKeysRef = useRef<Set<string>>(new Set());

  const claimAlertKey = useCallback((dedupKey: string): boolean => {
    if (handledNotifKeysRef.current.has(dedupKey)) {
      return false;
    }
    handledNotifKeysRef.current.add(dedupKey);
    setTimeout(() => {
      handledNotifKeysRef.current.delete(dedupKey);
    }, 15000);
    return true;
  }, []);

  const triggerOrderFeedback = useCallback(
    (kind: 'new' | 'cancel', title: string, body: string, data: Record<string, any> = {}) => {
      // Keyed by order id first: a push may arrive without the order number SignalR later sends.
      const dedupKey = `${kind}_${data?.orderId || data?.orderNumber || title}`;
      if (!claimAlertKey(dedupKey)) return;

      if (kind === 'cancel') {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
        if (Platform.OS === 'android') {
          Vibration.cancel();
          Vibration.vibrate(400);
          Notifications.scheduleNotificationAsync({
            content: {
              title,
              body,
              sound: 'order_cancelled.wav',
              data: { ...data, _isLocal: true },
              priority: Notifications.AndroidNotificationPriority.MAX,
              color: '#EF4444',
            },
            trigger: { channelId: CHANNEL_CANCELLED },
          }).catch((error) => logger.warn('notification', 'Failed to show cancellation notification', error));
        }
      } else {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        if (Platform.OS === 'android') {
          Vibration.cancel();
          Vibration.vibrate(250);
          Notifications.scheduleNotificationAsync({
            content: {
              title,
              body,
              sound: 'new_order.wav',
              data: { ...data, _isLocal: true },
              priority: Notifications.AndroidNotificationPriority.MAX,
              color: '#10B981',
            },
            trigger: { channelId: CHANNEL_NEW_ORDER },
          }).catch((error) => logger.warn('notification', 'Failed to show new order notification', error));
        }
      }
    },
    [claimAlertKey]
  );

  // Order to open from a tapped notification; opened by the routing effect once the driver
  // is signed in and inside the app (so it isn't overridden by the login redirect).
  const pendingTapOrderIdRef = useRef<string | null>(null);
  const handledTapIdsRef = useRef<Set<string>>(new Set());
  const [tapVersion, setTapVersion] = useState(0);

  const queueNotificationTap = useCallback((response: Notifications.NotificationResponse) => {
    const tapId = response.notification.request.identifier;
    if (handledTapIdsRef.current.has(tapId)) return;
    handledTapIdsRef.current.add(tapId);
    const data = response.notification.request.content.data;
    const orderId = data?.orderId || data?.relatedOrderId;
    if (!orderId) return;
    pendingTapOrderIdRef.current = String(orderId);
    setTapVersion((v) => v + 1);
  }, []);

  const handleSignalROrderUpdated = useCallback(
    (event: OrderUpdatedEvent) => {
      const currentDriver = store.getState().auth.driver;
      if (!currentDriver?.id) return;

      const { orderId, offerId, orderNumber, status } = event;
      const items = store.getState().assignment.items;
      const existing = items.find(
        (i) =>
          i.id === orderId ||
          (Boolean(offerId) && i.offerId === offerId) ||
          (Boolean(orderNumber) && i.code === orderNumber)
      );
      const displayCode = orderNumber || existing?.code || orderId;

      switch (status) {
        case 'offered': {
          triggerOrderFeedback(
            'new',
            'New order assigned',
            `Order ${displayCode} is ready to accept`,
            { orderId, relatedOrderId: orderId, orderNumber: displayCode, offerId }
          );

          if (!existing || existing.status === 'cancelled') {
            dispatch(addAssignment({
              id: orderId,
              offerId: offerId || orderId,
              code: displayCode,
              type: existing?.type || 'delivery',
              status: 'pending',
              customer: {
                name: 'Customer',
                phone: 'N/A',
                address: 'order details available after acceptance',
                location: { latitude: 0, longitude: 0 },
              },
              distanceKm: 0,
              etaMinutes: 0,
              itemCount: 0,
              totalAmount: 0,
              codAmount: 0,
              createdAt: new Date().toISOString(),
              items: [],
            }));
          }

          dispatch(fetchAssignmentById(orderId));
          dispatch(fetchWorkspaceSummary(currentDriver.id));
          dispatch(fetchNotifications());
          break;
        }

        case 'accepted': {
          const alreadyAccepted =
            existing &&
            ['accepted', 'en_route', 'arrived', 'in_progress'].includes(existing.status);
          if (!alreadyAccepted) {
            dispatch(fetchAssignmentById(orderId));
            dispatch(fetchWorkspaceSummary(currentDriver.id));
          }
          break;
        }

        case 'declined':
        case 'released':
        case 'expired':
        case 'reassigned': {
          // A delayed event for an old offer must not remove a newer offer for
          // the same order. Reconcile against the driver's current assignment
          // list before dropping the card.
          dispatch(fetchAssignments())
            .unwrap()
            .then((assignments) => {
              const stillAssigned = assignments.find(
                (assignment) =>
                  (assignment.id === orderId || assignment.offerId === offerId || assignment.code === displayCode) &&
                  ['pending', 'accepted', 'en_route', 'arrived', 'in_progress'].includes(assignment.status)
              );
              if (stillAssigned) return;

              const latestExisting = store.getState().assignment.items.find(
                (item) => item.id === orderId || (Boolean(orderNumber) && item.code === orderNumber)
              );
              const wasActiveOrPending =
                latestExisting &&
                ['pending', 'accepted', 'en_route', 'arrived', 'in_progress'].includes(latestExisting.status);

              if (wasActiveOrPending && (status === 'expired' || status === 'reassigned')) {
                Toast.show({
                  type: 'info',
                  text1: status === 'reassigned' ? 'Order Reassigned' : 'Offer Expired',
                  text2: `Order ${displayCode} is no longer assigned to you.`,
                });
              }

              dispatch(
                removeAssignment({
                  orderId,
                  offerId,
                  orderNumber: displayCode,
                  ignoreOfferGuard: status === 'reassigned',
                })
              );
              dispatch(fetchWorkspaceSummary(currentDriver.id));
              if (status === 'expired' || status === 'reassigned') dispatch(fetchNotifications());
            })
            .catch((error) => {
              logger.warn('signalr', `Could not reconcile ${status} event for order ${orderId}`, error);
            });
          break;
        }

        case 'cancelled': {
          // SignalR can deliver a cancellation for an earlier offer after the
          // same order has already been reassigned. Only cancel locally when the
          // latest server state still says this order is cancelled.
          dispatch(fetchAssignmentById(orderId))
            .unwrap()
            .then((assignment) => {
              if (assignment?.status !== 'cancelled') {
                logger.info('signalr', `Ignoring stale cancellation for order ${orderId}; current status is ${assignment?.status}`);
                return;
              }

              dispatch(markOrderCancelled(orderId));
              if (displayCode) dispatch(markOrderCancelled(displayCode));
              dispatch(showCancelledAlert(displayCode));

              triggerOrderFeedback(
                'cancel',
                'Order Cancelled',
                `Order ${displayCode} has been cancelled`,
                { orderId, relatedOrderId: orderId, orderNumber: displayCode, type: 'order.cancelled' }
              );

              dispatch(fetchAssignments());
              dispatch(fetchWorkspaceSummary(currentDriver.id));
              dispatch(fetchNotifications());
            })
            .catch((error) => {
              logger.warn('signalr', `Could not confirm cancellation for order ${orderId}`, error);
            });
          break;
        }

        case 'completed': {
          if (existing?.status !== 'completed') {
            dispatch(fetchAssignmentById(orderId));
            dispatch(fetchWorkspaceSummary(currentDriver.id));
          }
          break;
        }

        default: {
          dispatch(fetchAssignmentById(orderId));
          break;
        }
      }
    },
    [dispatch, triggerOrderFeedback]
  );

  // Push listeners are registered once; this ref always points at the current handler.
  const orderEventHandlerRef = useRef(handleSignalROrderUpdated);
  orderEventHandlerRef.current = handleSignalROrderUpdated;

  useEffect(() => {
    logger.info('bootstrap', '👋 SidhaHisab Rider starting up — dispatching initAuth');

    // Setup Android notification channels (new_order & order_cancelled sounds)
    NotificationService.setupAndroidChannels().catch((e) =>
      logger.warn('bootstrap', 'Failed to setup notification channels', e)
    );

    dispatch(initAuth())
      .then((result) => {
        logger.info('bootstrap', '✅ initAuth completed', result);
      })
      .catch((err) => {
        logger.error('bootstrap', '❌ initAuth failed', err);
      });

    // 1. HYDRATE ASSIGNMENTS FROM STORAGE BEFORE DISPATCHING ANY ASSIGNMENT ACTIONS
    // This prevents persistenceMiddleware from overwriting saved state with initial empty state
    Promise.all([
      AsyncStorage.getItem('persisted_assignments'),
      AsyncStorage.getItem('persisted_workspace_summary')
    ])
      .then(([assignmentsData, summaryData]) => {
        if (assignmentsData) {
          const parsed = JSON.parse(assignmentsData);
          if (Array.isArray(parsed) && parsed.length > 0) {
            dispatch(restoreAssignments(parsed));
          }
        }
        if (summaryData) {
          const parsed = JSON.parse(summaryData);
          if (parsed) {
            dispatch(restoreWorkspaceSummary(parsed));
          }
        }
      })
      .catch((e) => logger.error('bootstrap', 'Failed to restore assignments', e))
      .finally(() => {
        // Mark as hydrated so persistence middleware can start saving
        dispatch(setHydrated());
      });

    // Set up push notification listeners
    const notificationListener = NotificationService.addNotificationReceivedListener(async (notification) => {
      // Ignore locally scheduled notifications from triggering this listener (prevents recursion)
      const data = notification.request.content.data;
      if (data?._isLocal || (notification.request.trigger as any)?.type === 'timeInterval') {
        return;
      }

      logger.info('notification', 'Foreground notification received', {
        title: notification.request.content.title,
        body: notification.request.content.body
      });

      const currentDriver = store.getState().auth.driver;
      if (!currentDriver?.id) return;

      // The backend sends data.type and data.orderId on every push (PushNotificationService).
      // Handle them exactly like the matching SignalR event, which checks the server before
      // changing anything: no guessing from the title/body text, and no placeholder data is
      // merged over an order the app already has.
      const notifType = String(data?.type || '').toLowerCase();
      const orderId = data?.orderId || data?.relatedOrderId;
      const notifId = notification.request.identifier;
      if (!claimAlertKey(`push_${notifId || `${notifType}_${orderId}`}`)) {
        return;
      }

      dispatch(fetchNotifications());

      if (!orderId) {
        dispatch(fetchAssignments());
        dispatch(fetchWorkspaceSummary(currentDriver.id));
        return;
      }

      const eventStatusByPushType: Record<string, string> = {
        'assignment.offered': 'offered',
        'assignment.reassigned': 'reassigned',
        'order.cancelled': 'cancelled',
        // 'order.updated' and anything unknown: just reload that order from the server.
      };
      orderEventHandlerRef.current({
        orderId: String(orderId),
        offerId: null,
        orderNumber: '',
        status: eventStatusByPushType[notifType] ?? 'updated',
      });
    });

    const responseListener = NotificationService.addNotificationResponseReceivedListener((response) => {
      logger.info('notification', 'Notification clicked', { actionId: response.actionIdentifier });
      queueNotificationTap(response);
    });

    // A tap on a notification while the app was closed starts the app without firing the
    // listener above, so read that tap here. It is opened once the driver is signed in.
    Notifications.getLastNotificationResponseAsync()
      .then((response) => {
        if (response) queueNotificationTap(response);
      })
      .catch(() => {});

    return () => {
      Notifications.removeNotificationSubscription(notificationListener);
      Notifications.removeNotificationSubscription(responseListener);
    };
  }, [dispatch]);

  // ── AppState: refresh when app comes back to foreground ──────────────────────
  // When the app is in the background, the foreground notification listener
  // does NOT fire. So if a new order / cancellation arrives while minimised,
  // the user sees stale data until they pull-to-refresh.
  // Listening to AppState fixes this: the moment they open the app we
  // re-fetch everything — same as a manual pull-to-refresh but automatic.
  useEffect(() => {
    const handleAppStateChange = (nextState: AppStateStatus) => {
      if (nextState === 'active') {
        const currentDriver = store.getState().auth.driver;
        if (!currentDriver?.id) return;

        logger.info('appstate', 'App came to foreground — refreshing assignments');
        SignalRService.ensureConnected();
        dispatch(fetchAssignments());
        dispatch(fetchWorkspaceSummary(currentDriver.id));
        dispatch(fetchNotifications());
        dispatch(syncHistoryFromNotificationsThunk({ onlyToday: true }));
      }
    };

    const subscription = AppState.addEventListener('change', handleAppStateChange);
    return () => subscription.remove();
  }, [dispatch]);

  // Connect SignalR real-time hub while driver is authenticated; disconnect on logout
  useEffect(() => {
    if (!driver?.id) {
      SignalRService.stop();
      return;
    }

    dispatch(fetchOrderCompletionRequirements());
    SignalRService.start({
      onOrderUpdated: handleSignalROrderUpdated,
      onSyncRequired: () => {
        const activeDriver = store.getState().auth.driver;
        if (!activeDriver?.id) return;
        dispatch(fetchAssignments());
        dispatch(fetchWorkspaceSummary(activeDriver.id));
        dispatch(fetchNotifications());
      },
    });

    return () => {
      SignalRService.stop();
    };
  }, [driver?.id, dispatch, handleSignalROrderUpdated]);

  const segments = useSegments();

  // Global authentication state router hook
  useEffect(() => {
    if (isLoading) return;

    const inAuthGroup = segments[0] === 'auth';
    const isRoot = !segments.length || !segments[0];

    if (!driver && !inAuthGroup) {
      logger.info('bootstrap', '🔄 No driver session — routing to login screen');
      router.replace('/auth/login');
    } else if (driver && (inAuthGroup || isRoot)) {
      logger.info('bootstrap', '🔄 Driver session active — routing to workspace');
      if (!driver.hasPin) {
        router.replace('/pin-setup');
      } else {
        router.replace('/(tabs)');
      }
    } else if (driver && driver.hasPin && pendingTapOrderIdRef.current) {
      // Signed in and inside the app: open the order from the tapped notification.
      const orderId = pendingTapOrderIdRef.current;
      pendingTapOrderIdRef.current = null;
      router.push({ pathname: '/assignment/[id]', params: { id: orderId } });
    }
  }, [driver, isLoading, segments, tapVersion]);

  // A notification tap queued for one driver must not open after a sign-out (maybe for another driver).
  const previousDriverIdRef = useRef<string | undefined>(driver?.id);
  useEffect(() => {
    if (previousDriverIdRef.current && !driver?.id) pendingTapOrderIdRef.current = null;
    previousDriverIdRef.current = driver?.id;
  }, [driver?.id]);

  // FCM can rotate this phone's push token; register the new one so offers keep arriving.
  useEffect(() => {
    if (!driver?.id) return;
    const subscription = Notifications.addPushTokenListener((token) => {
      authService.registerDeviceToken(String(token.data)).catch(() => {});
    });
    return () => subscription.remove();
  }, [driver?.id]);

  return (
    <>
      {children}
      <CancellationModal />
    </>
  );
}

const toastConfig = {
  error: (props: any) => {
    const { isDark } = useTheme();
    const bg = isDark ? '#7f1d1d' : '#DC2626';
    const text1 = '#FFFFFF';
    const text2 = 'rgba(255, 255, 255, 0.9)';

    return (
      <View style={{
        alignSelf: 'center',
        backgroundColor: bg,
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderRadius: 12,
        flexDirection: 'row',
        alignItems: 'center',
        minWidth: 200,
        maxWidth: '90%',
      }}>
        <MaterialIcons name="error" size={20} color="#FFFFFF" />
        <View style={{ marginLeft: 10, flex: 1 }}>
          <Text style={{ color: text1, fontWeight: 'bold', fontSize: 13 }}>{props.text1 || 'Error'}</Text>
          {props.text2 ? <Text style={{ color: text2, fontSize: 12, marginTop: 1 }}>{props.text2}</Text> : null}
        </View>
      </View>
    );
  },
  success: (props: any) => {
    const { isDark, colors } = useTheme();
    const bg = colors.primary;
    const text1 = '#FFFFFF';
    const text2 = 'rgba(255, 255, 255, 0.9)';

    return (
      <View style={{
        alignSelf: 'center',
        backgroundColor: bg,
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderRadius: 12,
        flexDirection: 'row',
        alignItems: 'center',
        minWidth: 200,
        maxWidth: '90%',
      }}>
        <MaterialIcons name="check-circle" size={20} color="#FFFFFF" />
        <View style={{ marginLeft: 10, flex: 1 }}>
          <Text style={{ color: text1, fontWeight: 'bold', fontSize: 13 }}>{props.text1}</Text>
          {props.text2 ? <Text style={{ color: text2, fontSize: 12, marginTop: 1 }}>{props.text2}</Text> : null}
        </View>
      </View>
    );
  },
  warning: (props: any) => {
    const { isDark, colors } = useTheme();
    const bg = colors.warning;
    const text1 = '#FFFFFF';
    const text2 = 'rgba(255, 255, 255, 0.9)';

    return (
      <View style={{
        alignSelf: 'center',
        backgroundColor: bg,
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderRadius: 12,
        flexDirection: 'row',
        alignItems: 'center',
        minWidth: 200,
        maxWidth: '90%',
      }}>
        <MaterialIcons name="warning" size={20} color="#FFFFFF" />
        <View style={{ marginLeft: 10, flex: 1 }}>
          <Text style={{ color: text1, fontWeight: 'bold', fontSize: 13 }}>{props.text1 || 'Warning'}</Text>
          {props.text2 ? <Text style={{ color: text2, fontSize: 12, marginTop: 1 }}>{props.text2}</Text> : null}
        </View>
      </View>
    );
  }
};

function RootNavigator() {
  const { colors, isDark } = useTheme();
  const pathname = usePathname();

  useEffect(() => {
    // Edge-to-edge transparent status bar with dark icons for light theme and light icons for dark theme
    const barStyle = isDark ? 'light-content' : 'dark-content';
    RNStatusBar.setBarStyle(barStyle, true);
    if (Platform.OS === 'android') {
      RNStatusBar.setTranslucent(true);
      RNStatusBar.setBackgroundColor('transparent', true);
    }
  }, [pathname, isDark]);

  return (
    <>
      <StatusBar style={isDark ? "light" : "dark"} backgroundColor="transparent" translucent />
      <TabletWrapper>
        <Stack
          screenOptions={{
            headerShown: false,
            headerShadowVisible: false,
            animation: 'none',
            contentStyle: { backgroundColor: colors.background },
            headerStyle: {
              backgroundColor: colors.background,
            },
            headerTitleStyle: {
              ...typography.h3,
              fontSize: FontSize.medium,
              color: colors.textPrimary,
            },
            headerTitleAlign: 'left',
            headerTintColor: colors.textPrimary,
          }}
        >
          <Stack.Screen name="index" options={{ animation: 'none' }} />
          <Stack.Screen name="auth" options={{ animation: 'none' }} />
          <Stack.Screen name="(tabs)" options={{ animation: 'none' }} />
          <Stack.Screen name="assignment/[id]" options={{ headerShown: false, animation: 'default' }} />
        </Stack>
      </TabletWrapper>
      <Toast position="bottom" bottomOffset={100} config={toastConfig} />
    </>
  );
}

export default function RootLayout() {
  logger.debug('layout', '🔄 RootLayout render');

  const [fontsLoaded, fontError] = useFonts({
    ...MaterialIcons.font,
    ...FontAwesome.font,
    ...Ionicons.font,
    Roboto_400Regular,
    Roboto_500Medium,
    Roboto_700Bold,
  });

  const [appIsReady, setAppIsReady] = useState(false);

  // Log font load result whenever it changes
  useEffect(() => {
    if (fontError) {
      logger.warn('fonts', '⚠️  Font load error — falling back to system fonts', {
        message: fontError.message,
      });
      logger.warn('fonts', '⚠️  Fix: check font imports');
    } else if (fontsLoaded) {
      logger.info('fonts', '✅ All Roboto fonts loaded successfully (Roboto family active)');
    } else {
      logger.debug('fonts', '⏳ Fonts still loading...');
    }
  }, [fontsLoaded, fontError]);

  useEffect(() => {
    // Proceed even if fonts failed — fall back to system fonts
    if (fontsLoaded || fontError) {
      logger.info('layout', `🎯 App ready — fontsLoaded=${fontsLoaded} fontError=${!!fontError}`);
      setAppIsReady(true);
    }
  }, [fontsLoaded, fontError]);

  useEffect(() => {
    if (appIsReady) {
      logger.info('layout', '🌅 Hiding splash screen');
      SplashScreen.hideAsync().catch(err => {
        logger.warn('layout', '⚠️  Failed to hide splash screen', err);
      });
    }
  }, [appIsReady]);

  if (!appIsReady) {
    logger.debug('layout', '⏸️  appIsReady=false — returning null (splash visible)');
    return null;
  }

  logger.info('layout', '🪄  Rendering navigation tree');

  return (
    <RootErrorBoundary>
      <Provider store={store}>
        <ThemeProvider>
          <GestureHandlerRootView style={{ flex: 1 }}>
            <SafeAreaProvider>
              <AppBootstrap>
                <RootNavigator />
              </AppBootstrap>
            </SafeAreaProvider>
          </GestureHandlerRootView>
        </ThemeProvider>
      </Provider>
    </RootErrorBoundary>
  );
}
