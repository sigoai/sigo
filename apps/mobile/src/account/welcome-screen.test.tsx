import { onlineManager } from "@tanstack/react-query";
import { act, type ComponentProps } from "react";
import { createRoot } from "test-renderer";
import { afterEach, expect, it, vi } from "vitest";

const platform = vi.hoisted(() => ({ OS: "ios" }));
vi.mock("react-native", () => ({
  Platform: platform,
  StyleSheet: { create: <T,>(styles: T) => styles },
  Text: "Text",
  View: "View",
}));
vi.mock("react-native-svg", () => ({ default: "Svg", Path: "Path" }));
vi.mock("../platform/theme/useThemeColors.ts", () => ({ useThemeColors: () => ({}) }));
vi.mock("./service-choice.ts", () => ({
  isOfficial: (service: URL) => service.origin === "https://api.sigo.sh",
}));
vi.mock("./service-switch.tsx", () => ({
  QuietButton: "QuietButton",
  ServiceSwitch: "ServiceSwitch",
  serviceProblemText: () => "This server is newer than the app.",
}));
vi.mock("../ui/index.ts", () => ({
  Button: "Button",
  ConnectorMark: "ConnectorMark",
  EmptyArt: "EmptyArt",
  FormScrollView: "FormScrollView",
  GoogleMark: "GoogleMark",
}));

import { lastSignInProviderStore } from "../storage/preferences-storage.ts";
import { WelcomeScreen } from "./welcome-screen.tsx";

const SERVICE = new URL("https://api.sigo.sh");

function render(props: Partial<ComponentProps<typeof WelcomeScreen>> = {}) {
  const root = createRoot({ textComponentTypes: ["Text", "Button"] });
  act(() =>
    root.render(
      <WelcomeScreen
        service={SERVICE}
        providers={["apple", "github", "google"]}
        signingIn={undefined}
        signInProblem={undefined}
        accountDeleted={false}
        onSignIn={vi.fn()}
        onChangeService={vi.fn()}
        onScan={vi.fn()}
        {...props}
      />,
    ),
  );
  const all = (id: string) => root.container.queryAll((node) => node.props.testID === id);
  return { all, text: (id: string) => JSON.stringify(all(id)[0]?.toJSON() ?? null) };
}

afterEach(() => {
  platform.OS = "ios";
  lastSignInProviderStore.clear();
  onlineManager.setOnline(true);
});

it("offers Lark on the selected Service when enabled", () => {
  const onLark = vi.fn();
  const { all } = render({ onLark });
  act(() => all("sign-in-lark")[0]?.props.onPress());
  expect(onLark).toHaveBeenCalledOnce();
  expect(render().all("sign-in-lark")).toHaveLength(0);
  expect(
    render({ onLark, service: new URL("https://sigo.internal.example") }).all("sign-in-lark"),
  ).toHaveLength(1);
});

it("signs in each way, and says which one did not work", () => {
  const onSignIn = vi.fn();
  const onScan = vi.fn();
  const { all, text } = render({
    onSignIn,
    onScan,
    signInProblem: "GitHub did not sign you in. Try again.",
  });
  act(() => all("sign-in-apple")[0]?.props.onPress());
  act(() => all("sign-in-google")[0]?.props.onPress());
  act(() => all("scan-computer-code")[0]?.props.onPress());
  expect(onSignIn.mock.calls).toEqual([["apple"], ["google"]]);
  expect(onScan).toHaveBeenCalledTimes(1);
  expect(text("sign-in-problem")).toContain("GitHub did not sign you in. Try again.");
});

it("names the way that was used last, and offers the accounts that are still on the phone", () => {
  lastSignInProviderStore.setState({ [SERVICE.origin]: "github" });
  expect(render().text("sign-in-notice")).toContain("You used GitHub last time");
  expect(render().all("switch-account")).toHaveLength(0);
  const onSwitchAccount = vi.fn();
  const { all } = render({ onSwitchAccount });
  act(() => all("switch-account")[0]?.props.onPress());
  expect(onSwitchAccount).toHaveBeenCalledTimes(1);
});

it("starts nothing without a connection or while one way is under way", () => {
  const onSignIn = vi.fn();
  const busy = render({ onSignIn, signingIn: "apple" });
  expect(busy.all("sign-in-apple")[0]?.props.loading).toBe(true);
  expect(busy.all("scan-computer-code")[0]?.props.disabled).toBe(true);
  act(() => busy.all("sign-in-github")[0]?.props.onPress());
  act(() => onlineManager.setOnline(false));
  const offline = render({ onSignIn });
  act(() => offline.all("sign-in-github")[0]?.props.onPress());
  expect(offline.text("sign-in-problem")).toContain("No internet connection.");
  expect(onSignIn).not.toHaveBeenCalled();
});

it("has only the code of a computer on a server that is not Sigo's own", () => {
  // A browser sign-in started by another server could take over an official session.
  const { all } = render({ service: new URL("https://sigo.internal.example") });
  expect(all("sign-in-apple")).toHaveLength(0);
  expect(all("sign-in-github")).toHaveLength(0);
  expect(all("scan-computer-code")).toHaveLength(1);
});

it("keeps the ways to sign in while the server cannot be reached, and says so", () => {
  const { all, text } = render({ serviceProblem: { ok: false, reason: "unreachable" } });
  expect(text("sign-in-problem")).toContain("Sigo cannot be reached. Check your connection.");
  expect(all("sign-in-github")).toHaveLength(1);
  const own = render({
    service: new URL("https://sigo.internal.example"),
    providers: [],
    serviceProblem: { ok: false, reason: "unreachable" },
  });
  expect(own.text("sign-in-problem")).toContain("sigo.internal.example cannot be reached.");
  const newer = render({
    providers: [],
    serviceProblem: { ok: false, reason: "unsupported_version" },
  });
  expect(newer.text("sign-in-problem")).toContain("This server is newer than the app.");
});

it("names each mark for a screen reader, and has no Apple on Android", () => {
  const label = (id: string) => render().all(id)[0]?.props.accessibilityLabel;
  expect(label("sign-in-apple")).toBe("Continue with Apple");
  expect(label("sign-in-github")).toBe("Continue with GitHub");
  expect(label("sign-in-google")).toBe("Continue with Google");
  platform.OS = "android";
  const android = render();
  expect(android.all("sign-in-apple")).toHaveLength(0);
  expect(android.all("sign-in-google")).toHaveLength(1);
});
