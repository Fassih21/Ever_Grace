import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.evergrace.clinic',
  appName: 'Evergrace',
  webDir: 'www',
  android: {
    path: '../android',
  },
  server: {
    url: 'https://ever-grace.webstudio880.workers.dev',
    androidScheme: 'https',
  },
};

export default config;
