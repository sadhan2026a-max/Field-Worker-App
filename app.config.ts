import { ConfigContext, ExpoConfig } from 'expo/config';

/**
 * Build-time settings on top of app.json.
 *
 * GOOGLE_MAPS_ANDROID_API_KEY: Google Maps SDK for Android key, restricted in Google Cloud to
 *   package com.sidhahisab.fieldoperation.app + the release SHA-1. Set it as an EAS environment
 *   variable (or in your shell for local builds). Without it the route map shows no tiles.
 * EXPO_PUBLIC_BASE_URL (optional): API address for this build; defaults to the HTTPS production
 *   API in src/shared/services/axios.ts.
 */
export default ({ config }: ConfigContext): ExpoConfig => {
  const mapsKey = process.env.GOOGLE_MAPS_ANDROID_API_KEY ?? '';
  if (!mapsKey) {
    console.warn('[app.config] GOOGLE_MAPS_ANDROID_API_KEY is not set: Android maps will be blank.');
  }

  return {
    ...(config as ExpoConfig),
    android: {
      ...config.android,
      config: {
        ...config.android?.config,
        googleMaps: { apiKey: mapsKey },
      },
    },
  };
};
