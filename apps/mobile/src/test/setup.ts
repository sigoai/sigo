import { vi } from "vitest";

(globalThis as { __DEV__?: boolean }).__DEV__ = true;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("expo-sqlite/kv-store", () => ({
  default: {
    getAllKeysSync: () => Object.keys(localStorage),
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
