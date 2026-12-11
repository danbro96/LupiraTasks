// Must be first: polyfills global `crypto` (for uuid) before any module that mints an id loads.
import '@danbro96/lupira-expo-oidc/crypto';

// Hermes has no Temporal; the domain reads it as a global.
import 'temporal-polyfill/global';

// gesture-handler must be imported once, before any react-native rendering, in the entry file.
import 'react-native-gesture-handler';

// Before anything issues a request; the generated clients resolve their transport at call time.
import './src/data/api/installTransport';

import { registerRootComponent } from 'expo';

import App from './App';

// registerRootComponent calls AppRegistry.registerComponent('main', () => App);
// It also ensures that whether you load the app in Expo Go or in a native build,
// the environment is set up appropriately.
registerRootComponent(App);
