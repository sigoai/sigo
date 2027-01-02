import { vi } from "vitest";

(globalThis as { __DEV__?: boolean }).__DEV__ = true;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// Schedule and cancel frames via timers while always returning numeric handles in Node tests.
if (typeof globalThis.requestAnimationFrame === "undefined") {
  let nextFrameHandle = 1;
  const scheduledFrames = new Map<number, ReturnType<typeof setTimeout>>();

  globalThis.requestAnimationFrame = (callback) => {
    const handle = nextFrameHandle++;
    const timer = setTimeout(() => {
      scheduledFrames.delete(handle);
      callback(performance.now());
    }, 0);
    scheduledFrames.set(handle, timer);
    return handle;
  };
  globalThis.cancelAnimationFrame = (handle) => {
    if (handle == null) return;
    const timer = scheduledFrames.get(handle);
    if (timer === undefined) return;
    scheduledFrames.delete(handle);
    clearTimeout(timer);
  };
}

vi.mock("expo-sqlite/kv-store", () => ({
  default: {
    // Node's Web Storage exposes its methods to `Object.keys`, so list keys through `key(index)`.
    getAllKeysSync: () =>
      Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index) ?? ""),
    getItemSync: (key: string) => localStorage.getItem(key),
    setItemSync: (key: string, value: string) => localStorage.setItem(key, value),
    removeItemSync: (key: string) => localStorage.removeItem(key),
  },
}));

vi.mock("expo-secure-store", () => ({
  getItem: (key: string) => localStorage.getItem(key),
  setItem: (key: string, value: string) => localStorage.setItem(key, value),
  getItemAsync: async (key: string) => localStorage.getItem(key),
  setItemAsync: async (key: string, value: string) => localStorage.setItem(key, value),
  deleteItemAsync: async (key: string) => localStorage.removeItem(key),
}));

// Account storage is reachable from Access recovery; these suites run without an Expo runtime.
vi.mock("expo-constants", () => ({ default: {} }));
vi.mock("expo-linking", () => ({ createURL: (path: string) => `sigo://${path}` }));
vi.mock("expo-apple-authentication", () => ({ isAvailableAsync: async () => false }));
vi.mock("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));

// What a page saves goes through native modules; tests see the files in `disk` and the calls on the mocks.
vi.mock("expo-file-system", async () => (await import("./expo-files.ts")).expoFileSystemMock);
vi.mock("expo-media-library", () => ({
  Asset: { create: vi.fn(async () => ({})) },
  requestPermissionsAsync: vi.fn(async () => ({ granted: true })),
}));
vi.mock("react-native-quick-base64", () => ({
  fromByteArray: (bytes: Uint8Array) => Buffer.from(bytes).toString("base64"),
  toByteArray: (text: string) => new Uint8Array(Buffer.from(text, "base64")),
}));
vi.mock("expo-sharing", () => ({ shareAsync: vi.fn(async () => undefined) }));

// Message box history keys wrap a native view; tests drive `onKey` on this host element instead.
vi.mock("../terminal-history-keys.tsx", async () => {
  const { createElement } = await import("react");
  return {
    TerminalHistoryKeys: (props: Record<string, unknown>) =>
      createElement("TerminalHistoryKeys", props),
  };
});

// The hardware keyboard signal is a native module; tests see no keyboard unless they mock `../hardware-keyboard.ts`.
vi.mock("../../modules/hardware-keyboard/index.ts", () => ({ HardwareKeyboardNative: null }));

// Dictation is a native module; tests cannot dictate unless they pass their own backend.
vi.mock("../../modules/voice-dictation/index.ts", () => ({ VoiceDictationNative: null }));

// The press look needs Reanimated, which most tests have no double for; it is a plain Pressable to them.
vi.mock("../ui/primitives/press/Press.tsx", () => ({ Press: "Pressable" }));

// Haptics are a native module.
vi.mock("expo-haptics", () => ({
  impactAsync: vi.fn(async () => undefined),
  selectionAsync: vi.fn(async () => undefined),
  ImpactFeedbackStyle: { Light: "light", Medium: "medium", Heavy: "heavy" },
}));

// Icon host acts as a placeholder node in tests; real @expo/vector-icons imports unmocked RN modules.
vi.mock("@expo/vector-icons", () => ({ Ionicons: "Ionicons" }));

// Real NativeTabs container depends on native screens; component unit tests keep only the public boundary, while visuals and navigation are verified on simulator.
vi.mock("expo-router", () => ({ ExpoRoot: "ExpoRoot" }));
vi.mock("../ui/patterns/home-tab-bar/route-context.js", () => ({ homeTabRoutes: vi.fn() }));
// Native header subviews (SIGO-658) are host strings too: they only appear inside `headerConfig.children`, so tests
// assert them as element props (see `src/page-header/testing.ts`). Add any newly imported screens export here.
vi.mock("react-native-screens", () => ({
  Screen: "Screen",
  ScreenStack: "ScreenStack",
  ScreenStackHeaderConfig: "ScreenStackHeaderConfig",
  ScreenStackHeaderCenterView: "ScreenStackHeaderCenterView",
  ScreenStackHeaderLeftView: "ScreenStackHeaderLeftView",
  ScreenStackHeaderRightView: "ScreenStackHeaderRightView",
  ScreenStackHeaderSearchBarView: "ScreenStackHeaderSearchBarView",
  ScreenStackItem: "ScreenStackItem",
  SearchBar: "SearchBar",
}));

// test-renderer 1.1's reconciler does not support React 19.3 useEffectEvent yet; polyfill it
// per React semantics ("read the latest committed callback on call") for tests only.
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useEffectEvent: <Args extends unknown[], Result>(callback: (...args: Args) => Result) => {
      const latest = actual.useRef(callback);
      actual.useInsertionEffect(() => {
        latest.current = callback;
      });
      return (...args: Args) => latest.current(...args);
    },
  };
});

// Clipboard and Photos are native. Tests that exercise their results provide their own responses.
vi.mock("expo-clipboard", () => ({
  getImageAsync: vi.fn(),
  setStringAsync: vi.fn(async () => true),
}));
vi.mock("expo-image-manipulator", () => ({
  ImageManipulator: { manipulate: vi.fn() },
  SaveFormat: { JPEG: "jpeg" },
}));
vi.mock("expo-document-picker", () => ({
  getDocumentAsync: vi.fn(async () => ({ canceled: true, assets: null })),
}));
vi.mock("expo-image-picker", () => ({
  launchCameraAsync: vi.fn(async () => ({ canceled: true, assets: null })),
  launchImageLibraryAsync: vi.fn(async () => ({ canceled: true, assets: null })),
  requestCameraPermissionsAsync: vi.fn(async () => ({ granted: true })),
  UIImagePickerPreferredAssetRepresentationMode: { Current: "current" },
}));

// Keyboard-driven motion runs on the UI thread natively; tests render its hosts as plain elements: the provider passes
// children through, the chat list is a ScrollView host, and the keyboard reads as closed.
vi.mock("react-native-keyboard-controller", async () => {
  const { createElement, useImperativeHandle } = await import("react");
  const closed = { value: 0, get: () => 0, set: () => undefined };
  return {
    KeyboardProvider: ({ children }: { children?: unknown }) => children,
    KeyboardAvoidingView: "KeyboardAvoidingView",
    // A host "ScrollView" whose ref scrolls nowhere: tests read its props and drive its events.
    KeyboardChatScrollView: ({ ref, ...props }: Record<string, unknown>) => {
      useImperativeHandle(ref as never, () => ({
        scrollTo: () => undefined,
        scrollToEnd: () => undefined,
      }));
      return createElement("ScrollView", props);
    },
    useReanimatedKeyboardAnimation: () => ({ height: closed, progress: closed }),
    // The keyboard is down in tests: dismissing resolves at once.
    useKeyboardState: vi.fn(() => false),
    KeyboardController: { isVisible: () => false, dismiss: vi.fn(() => Promise.resolve()) },
  };
});
