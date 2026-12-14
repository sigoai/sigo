import { vi } from "vitest";

(globalThis as { __DEV__?: boolean }).__DEV__ = true;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// Node returns a Timeout object, while browser timers use numeric handles.
if (typeof globalThis.requestAnimationFrame === "undefined") {
  const toFrameHandle = (handle: number | NodeJS.Timeout) => Number(handle);
  globalThis.requestAnimationFrame = (callback) =>
    toFrameHandle(setTimeout(() => callback(performance.now()), 0));
  globalThis.cancelAnimationFrame = (handle) => clearTimeout(handle);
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
  getItemAsync: async (key: string) => localStorage.getItem(key),
  setItemAsync: async (key: string, value: string) => localStorage.setItem(key, value),
  deleteItemAsync: async (key: string) => localStorage.removeItem(key),
}));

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

// Haptics are a native module; the terminal input switch plays one per switch, Chat's Jump to latest one per tap.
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

// Keyboard-driven motion runs on the UI thread natively; tests render its hosts as plain elements: the provider passes
// children through, the chat list is a ScrollView host, and the keyboard reads as closed.
vi.mock("react-native-keyboard-controller", async () => {
  const { createElement, useImperativeHandle } = await import("react");
  const closed = { value: 0, get: () => 0, set: () => undefined };
  return {
    KeyboardProvider: ({ children }: { children?: unknown }) => children,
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
    KeyboardController: { isVisible: () => false, dismiss: () => Promise.resolve() },
  };
});
