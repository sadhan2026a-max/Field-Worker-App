import { useEffect, useState } from 'react';
import * as Location from 'expo-location';
import { updateLocation } from '../api/authService';
import { useAppSelector } from '@/store/hooks';
import { selectDriver } from '@/features/auth/redux/authSlice';

// Send a position when the driver has moved this far…
const MOVE_DISTANCE_M = 50;
// …but never more often than this,
const MIN_SEND_GAP_MS = 30_000;
// and at least this often while online, even when standing still. The server treats a driver
// with no ping for Assignment:MaxDriverIdleMinutes as not using the app, so this heartbeat
// keeps an available driver who is waiting in one place eligible for auto-assignment.
const HEARTBEAT_MS = 5 * 60_000;

/**
 * Sends the driver's position to the server while the app is open and the driver is
 * Available or Busy. Stops when the driver goes Offline or logs out.
 */
export function useLocationTracking() {
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const driver = useAppSelector(selectDriver);
  const isOnline = Boolean(driver?.id) && driver?.status !== 'Offline';

  useEffect(() => {
    if (!isOnline) return;

    // `cancelled` covers the permission prompt still being open when the effect is cleaned up
    // (logout, going Offline): a watcher created after that is removed immediately.
    let cancelled = false;
    let subscription: Location.LocationSubscription | null = null;
    let heartbeat: ReturnType<typeof setInterval> | null = null;
    let lastSentAt = 0;
    let lastCoords: { latitude: number; longitude: number } | null = null;

    const send = (coords: { latitude: number; longitude: number }, force = false) => {
      lastCoords = coords;
      const now = Date.now();
      if (!force && now - lastSentAt < MIN_SEND_GAP_MS) return;
      lastSentAt = now;
      updateLocation(coords.latitude, coords.longitude);
    };

    (async () => {
      try {
        const { status } = await Location.requestForegroundPermissionsAsync();
        if (cancelled) return;
        if (status !== 'granted') {
          setErrorMsg('Permission to access location was denied');
          return;
        }

        // The first fix can fail (GPS warming up, indoors, location just switched on). Tracking
        // must still start: the watcher and the heartbeat below send a position once one exists.
        try {
          const initial = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
          if (cancelled) return;
          send(initial.coords, true);
        } catch (error: any) {
          console.warn('No first location fix yet:', error?.message);
        }
        if (cancelled) return;

        // The watcher can fail to start (location services off); the tick below retries it.
        const startWatcher = async () => {
          if (subscription || cancelled) return;
          try {
            const sub = await Location.watchPositionAsync(
              { accuracy: Location.Accuracy.Balanced, distanceInterval: MOVE_DISTANCE_M },
              (location) => send(location.coords),
            );
            if (cancelled) sub.remove();
            else subscription = sub;
          } catch (error: any) {
            console.warn('Location watcher not started yet:', error?.message);
          }
        };

        // Every minute: keep the watcher running, retry a position while there is none (one try at
        // a time), and send a heartbeat so the server knows the driver is still online.
        let fetching = false;
        heartbeat = setInterval(() => {
          void startWatcher();
          if (lastCoords) {
            if (Date.now() - lastSentAt >= HEARTBEAT_MS) send(lastCoords, true);
            return;
          }
          if (fetching) return;
          fetching = true;
          Location.getLastKnownPositionAsync()
            .then((p) => p ?? Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }))
            .then((p) => { if (!cancelled && p && !lastCoords) send(p.coords, true); })
            .catch(() => {})
            .finally(() => { fetching = false; });
        }, 60_000);

        await startWatcher();
      } catch (error: any) {
        console.warn('Error starting location tracking:', error?.message);
      }
    })();

    return () => {
      cancelled = true;
      subscription?.remove();
      if (heartbeat) clearInterval(heartbeat);
    };
  }, [isOnline]);

  return { errorMsg };
}
