// Must run first: Hermes lacks crypto.subtle by default, and the Relay handshake (@sigo/relay-tunnel
// HPKE and ECDSA) reads globalThis.crypto on first call; install() registers native quick-crypto as WebCrypto.
import { install } from "react-native-quick-crypto";

install();

import "react-native-gesture-handler";
import { registerRootComponent } from "expo";

import "./global.css";
import { listenNotificationActions } from "./src/notification-actions.ts";
import { Sigo } from "./src/sigo.tsx";

// Lock-screen notification actions can launch the app in the background; attach the listener before mounting UI.
listenNotificationActions();

// NativeWind v4 css-interop triggers an RN 0.88 deprecation warning from remapProps(ImageBackground) on startup.
// The app does not use ImageBackground; this is upstream dev-time noise, left unsuppressed until NativeWind fixes it.
// Only mount the component Gallery (sigo://dev/gallery or dev menu) in dev builds. In production builds Metro folds __DEV__
// to false so this require and src/dev are stripped from the bundle; `bundle:check` verifies Gallery markers are absent from release bundles.
const Root = __DEV__ ? require("./src/dev/dev-root.tsx").DevRoot : Sigo;

registerRootComponent(Root);
