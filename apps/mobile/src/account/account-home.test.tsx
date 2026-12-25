import { act, type ComponentProps } from "react";
import { createRoot } from "test-renderer";
import { beforeEach, expect, it, vi } from "vitest";

const alert = vi.hoisted(() => vi.fn());
const session = vi.hoisted(() => ({ unavailable: false, checking: false }));
const signOut = vi.hoisted(() => vi.fn(async (): Promise<string[]> => []));
vi.mock("react-native", () => ({
  Alert: { alert },
  StyleSheet: { create: <T,>(styles: T) => styles },
  View: "View",
}));
vi.mock("../ui/index.ts", () => ({
  Callout: "Callout",
  FormScrollView: "FormScrollView",
  LoadingPanel: "LoadingPanel",
}));
vi.mock("../home-tabs.tsx", () => ({ HomeTabs: "HomeTabs" }));
vi.mock("./use-account.ts", () => ({
  useAccount: () => ({
    state: session.unavailable
      ? { kind: "unavailable", problem: { ok: false, reason: "unreachable" } }
      : { kind: "signed_in", name: "Mei", email: "mei@example.com" },
    checking: session.checking,
    signOut,
    deleteAccount: vi.fn(),
    reload: vi.fn(),
  }),
}));
vi.mock("./device-confirm.tsx", () => ({ DeviceConfirmScreen: "DeviceConfirmScreen" }));
vi.mock("./spaces-home.tsx", () => ({ SpacesHome: "SpacesHome" }));
vi.mock("./welcome-screen.tsx", () => ({ WelcomeScreen: "WelcomeScreen" }));
vi.mock("./service-switch.tsx", () => ({
  ServiceSwitch: "ServiceSwitch",
  serviceProblemText: () => "Could not reach this address.",
}));
vi.mock("./account-client.ts", () => ({}));

import { AccountHome } from "./account-home.tsx";
import { selectSpacesFilter, spacesFilterStore } from "./spaces-filter.ts";

function render(split: boolean) {
  const props = {
    service: new URL("https://api.sigo.sh"),
    split,
    active: true,
    spacesActive: true,
    spacesOpen: false,
    onSpacesOpen: vi.fn(),
    tab: "inbox",
    onTab: vi.fn(),
    onSignedIn: vi.fn(),
  };
  const root = createRoot();
  act(() =>
    root.render(<AccountHome {...(props as unknown as ComponentProps<typeof AccountHome>)} />),
  );
  const tabs = () => root.container.queryAll((node) => node.type === "HomeTabs")[0]?.props;
  return { root, props, tabs };
}

beforeEach(() => alert.mockClear());

it("expands the collapsed Spaces section on iPad when a computer is opened there", () => {
  const ipad = render(true);
  act(() => ipad.tabs()?.showInSpaces({ id: "mac", name: "MacBook" }));
  expect(ipad.props.onSpacesOpen).toHaveBeenCalledWith(true);
  expect(spacesFilterStore.getState()).toEqual({ kind: "all" });
  act(() => ipad.root.unmount());

  const phone = render(false);
  act(() => phone.tabs()?.showInSpaces({ id: "mac", name: "MacBook" }));
  expect(phone.props.onTab).toHaveBeenCalledWith("spaces");
  expect(phone.tabs()?.currentEnvironmentId).toBe("mac");
  act(() => selectSpacesFilter({ kind: "computer", id: "vps" }));
  expect(phone.tabs()?.currentEnvironmentId).toBe("vps");
  act(() => selectSpacesFilter({ kind: "computer", id: "mac" }));
  expect(phone.props.onSpacesOpen).not.toHaveBeenCalled();
  expect(spacesFilterStore.getState()).toEqual({ kind: "computer", id: "mac" });
  act(() => phone.root.unmount());
});

it("says when signing out did not go through", async () => {
  signOut.mockRejectedValueOnce(new Error("Network request failed"));
  const { root, tabs } = render(false);
  await act(async () => tabs()?.onSignOut());
  expect(alert).toHaveBeenCalledWith("Could not sign out", "Check your connection and try again.");
  act(() => root.unmount());
});

it("signs out quietly, or names the computers that could not be told", async () => {
  const { root, tabs } = render(false);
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

it("shows that Retry is checking the unreachable server again", () => {
  session.unavailable = true;
  session.checking = true;
  const { root } = render(false);
  const callout = root.container.queryAll((node) => node.props.testID === "service-unavailable")[0];
  expect(callout?.props.action).toMatchObject({ label: "Retry", loading: true });
  act(() => root.unmount());
  session.unavailable = false;
  session.checking = false;
});
