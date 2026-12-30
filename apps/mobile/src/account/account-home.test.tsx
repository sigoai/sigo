import { act, type ComponentProps } from "react";
import { createRoot } from "test-renderer";
import { beforeEach, expect, it, vi } from "vitest";

const alert = vi.hoisted(() => vi.fn());
const session = vi.hoisted(() => ({
  unreachable: false,
  reload: vi.fn(),
  switchTo: vi.fn(async () => undefined),
}));
const signOut = vi.hoisted(() => vi.fn(async (): Promise<string[]> => []));
vi.mock("react-native", () => ({
  Alert: { alert },
}));
vi.mock("../ui/index.ts", () => ({
  LoadingPanel: "LoadingPanel",
  useSheet: () => ({}),
}));
vi.mock("./lark-address.tsx", () => ({ useLarkAddress: () => ({}) }));
vi.mock("./accounts-sheet.tsx", () => ({ AccountsSheet: "AccountsSheet" }));
vi.mock("../home-tabs.tsx", () => ({ HomeTabs: "HomeTabs" }));
vi.mock("./use-account.ts", () => ({
  useAccount: () => ({
    state: session.unreachable
      ? { kind: "unreachable" }
      : { kind: "signed_in", name: "Mei", email: "mei@example.com" },
    others: [],
    switchTo: session.switchTo,
    signOut,
    deleteAccount: vi.fn(),
    reload: session.reload,
  }),
}));
vi.mock("./welcome-screen.tsx", () => ({
  UnreachableScreen: "UnreachableScreen",
  WelcomeScreen: "WelcomeScreen",
}));
vi.mock("./account-client.ts", () => ({}));

import { AccountHome } from "./account-home.tsx";

function render() {
  const props = {
    service: new URL("https://api.sigo.sh"),
    split: false,
    active: true,
    tab: "inbox",
    onTab: vi.fn(),
    onSignedIn: vi.fn(),
  };
  const root = createRoot();
  act(() =>
    root.render(<AccountHome {...(props as unknown as ComponentProps<typeof AccountHome>)} />),
  );
  const tabs = () => root.container.queryAll((node) => node.type === "HomeTabs")[0]?.props;
  return { root, tabs };
}

beforeEach(() => alert.mockClear());

it("says when signing out did not go through", async () => {
  signOut.mockRejectedValueOnce(new Error("Network request failed"));
  const { root, tabs } = render();
  await act(async () => tabs()?.onSignOut());
  expect(alert).toHaveBeenCalledWith("Could not sign out", "Check your connection and try again.");
  act(() => root.unmount());
});

it("signs out quietly, or names the computers that could not be told", async () => {
  const { root, tabs } = render();
  await act(async () => tabs()?.onSignOut());
  expect(alert).not.toHaveBeenCalled();
  signOut.mockResolvedValueOnce(["Studio", "Laptop"]);
  await act(async () => tabs()?.onSignOut());
  expect(alert).toHaveBeenCalledWith(
    "Signed out",
    "Could not reach Studio, Laptop. This device can no longer connect, but it stays in the device list there until you remove it.",
  );
  act(() => root.unmount());
});

it("says when switching to another account did not work", async () => {
  session.switchTo.mockRejectedValueOnce(new Error("Keychain is not available"));
  const { root, tabs } = render();
  await act(async () => tabs()?.accounts.onSwitch({ id: "work" }));
  expect(alert).toHaveBeenCalledWith("Could not switch account", "Try again.");
  act(() => root.unmount());
});

it("asks the server again when it could not say who is signed in", () => {
  session.unreachable = true;
  const { root, tabs } = render();
  expect(tabs()).toBeUndefined();
  root.container.queryAll((node) => node.type === "UnreachableScreen")[0]?.props.onRetry();
  expect(session.reload).toHaveBeenCalledTimes(1);
  act(() => root.unmount());
  session.unreachable = false;
});
