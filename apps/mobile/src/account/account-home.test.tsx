import { act, type ComponentProps } from "react";
import { createRoot } from "test-renderer";
import { beforeEach, expect, it, vi } from "vitest";

const alert = vi.hoisted(() => vi.fn());
const session = vi.hoisted(() => ({ unavailable: false, checking: false }));
const signOut = vi.hoisted(() => vi.fn(async (): Promise<string[]> => []));
vi.mock("react-native", () => ({
  Alert: { alert },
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
vi.mock("./welcome-screen.tsx", () => ({ WelcomeScreen: "WelcomeScreen" }));
vi.mock("./service-switch.tsx", () => ({
  ServiceSwitch: "ServiceSwitch",
  serviceProblemText: () => "Could not reach this address.",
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

it("shows that Retry is checking the unreachable server again", () => {
  session.unavailable = true;
  session.checking = true;
  const { root } = render();
  const callout = root.container.queryAll((node) => node.props.testID === "service-unavailable")[0];
  expect(callout?.props.action).toMatchObject({ label: "Retry", loading: true });
  act(() => root.unmount());
  session.unavailable = false;
  session.checking = false;
});
