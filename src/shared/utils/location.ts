import { useState, useEffect } from 'react';
import * as Location from 'expo-location';
import { Coordinates } from '@/domain/entities/Assignment';

export function useCurrentLocation() {
  const [location, setLocation] = useState<Coordinates | null>(null);

  useEffect(() => {
    let isMounted = true;
    let subscription: Location.LocationSubscription | null = null;

    (async () => {
      try {
        const { status } = await Location.requestForegroundPermissionsAsync();
        if (status !== 'granted') return;

        // 1. Instantly get last known position (fast, 0ms latency)
        const lastKnown = await Location.getLastKnownPositionAsync({});
        if (lastKnown && isMounted) {
          setLocation({
            latitude: lastKnown.coords.latitude,
            longitude: lastKnown.coords.longitude,
          });
        }

        // 2. Fetch fresh balanced GPS position
        const current = await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.Balanced,
        });
        if (current && isMounted) {
          setLocation({
            latitude: current.coords.latitude,
            longitude: current.coords.longitude,
          });
        }

        // 3. Start live position watcher for real-time tracking
        subscription = await Location.watchPositionAsync(
          {
            accuracy: Location.Accuracy.Balanced,
            timeInterval: 3000,
            distanceInterval: 5,
          },
          (newLoc) => {
            if (isMounted && newLoc?.coords) {
              setLocation({
                latitude: newLoc.coords.latitude,
                longitude: newLoc.coords.longitude,
              });
            }
          }
        );
      } catch (e) {
        console.warn('Failed to get location', e);
      }
    })();

    return () => {
      isMounted = false;
      if (subscription) {
        subscription.remove();
      }
    };
  }, []);

  return location;
}

export function calculateDistanceKm(loc1: Coordinates | null, loc2: Coordinates | null): number {
  if (!loc1 || !loc2) return 0;
  if (loc2.latitude === 0 && loc2.longitude === 0) return 0;

  const R = 6371; // Radius of the earth in km
  const dLat = (loc2.latitude - loc1.latitude) * Math.PI / 180;
  const dLon = (loc2.longitude - loc1.longitude) * Math.PI / 180;
  const a = 
    Math.sin(dLat/2) * Math.sin(dLat/2) +
    Math.cos(loc1.latitude * Math.PI / 180) * Math.cos(loc2.latitude * Math.PI / 180) * 
    Math.sin(dLon/2) * Math.sin(dLon/2); 
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a)); 
  return Number((R * c).toFixed(1));
}

/**
 * The driver's position to attach to en-route / arrived / proof, or null.
 * Never shows a permission prompt and never waits more than `timeoutMs`,
 * so a missing GPS fix can't block the driver's action.
 */
export async function getPositionForUpload(timeoutMs = 5000): Promise<{ lat: number; lng: number } | null> {
  try {
    const { status } = await Location.getForegroundPermissionsAsync();
    if (status !== 'granted') return null;

    // A fix from the last 2 minutes is good enough and returns instantly.
    const lastKnown = await Location.getLastKnownPositionAsync({ maxAge: 120000 });
    if (lastKnown) return { lat: lastKnown.coords.latitude, lng: lastKnown.coords.longitude };

    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs));
    const current = await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
      timeout,
    ]);
    return current ? { lat: current.coords.latitude, lng: current.coords.longitude } : null;
  } catch {
    return null;
  }
}
