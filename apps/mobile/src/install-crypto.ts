import { install } from "react-native-quick-crypto";

// Hermes has no WebCrypto; this registers the native one as `globalThis.crypto`. Imports run before the statements of
// the file that has them, so a call in `index.js` would come after every module that needs crypto while it loads.
// Importing this module first is what puts it first.
install();
