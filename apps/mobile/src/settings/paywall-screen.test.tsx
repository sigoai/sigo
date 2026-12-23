import { act } from "react";
import { createRoot } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({
  Linking: { openURL: vi.fn(async () => undefined) },
  Pressable: "Pressable",
  StyleSheet: { create: (styles: object) => styles, hairlineWidth: 0.5 },
  Text: "Text",
  View: "View",
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 47, right: 0, bottom: 34, left: 0 }),
}));
vi.mock("../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({
    accent: "#8B93FF",
    fgMuted: "#999",
    lineHair: "#333",
  }),
}));
vi.mock("../ui/index.ts", () => ({
  Button: "Button",
  Callout: "Callout",
  Card: "Card",
  FormScrollView: "FormScrollView",
  Icon: "Icon",
  Segmented: "Segmented",
}));

import { PaywallScreen } from "./paywall-screen.tsx";

describe("PaywallScreen (IOSPaywall)", () => {
  it("switches between Pro/Max and Yearly/Monthly and sends the purchase through the channel", async () => {
    const onPurchase = vi.fn(async () => ({
      kind: "failed" as const,
      message: "The App Store did not finish the purchase.",
    }));
    const renderer = createRoot({ textComponentTypes: ["Text", "Button", "Callout"] });
    act(() =>
      renderer.render(
        <PaywallScreen currentPlan="free" onDone={vi.fn()} onPurchase={onPurchase} />,
      ),
    );

    const cta = () => renderer.container.queryAll(({ props }) => props.testID === "paywall-cta")[0];
    expect(cta()?.props.children).toBe("Get Pro for $96 a year");

    const segment = renderer.container.queryAll(
      ({ props }) => props.testID === "paywall-plan-segment",
    )[0];
    act(() => segment?.props.onChange("max"));
    expect(cta()?.props.children).toBe("Get Max for $240 a year");

    const monthly = renderer.container.queryAll(
      ({ props }) => props.testID === "paywall-period-monthly",
    )[0];
    act(() => monthly?.props.onPress());
    expect(cta()?.props.children).toBe("Get Max for $25 a month");

    await act(async () => {
      await cta()?.props.onPress();
    });
    expect(onPurchase).toHaveBeenCalledTimes(1);
    const notice = renderer.container.queryAll(({ props }) => props.testID === "paywall-notice")[0];
    expect(String(notice?.props.children)).toBe("The App Store did not finish the purchase.");

    act(() => renderer.unmount());
  });

  it("offers no purchase and says why when this build has no purchase channel", () => {
    const onDone = vi.fn();
    const renderer = createRoot({ textComponentTypes: ["Text", "Button"] });
    act(() => renderer.render(<PaywallScreen currentPlan="free" onDone={onDone} />));
    const byId = (id: string) => renderer.container.queryAll(({ props }) => props.testID === id);

    expect(byId("paywall-cta")).toHaveLength(0);
    expect(byId("paywall-period-yearly")).toHaveLength(0);
    expect(byId("paywall-period-monthly")).toHaveLength(0);
    const tree = JSON.stringify(renderer.container.toJSON());
    expect(tree).not.toContain("Apple Account");
    expect(tree).toContain("You can't buy a plan in this version of Sigo yet.");

    // What each plan includes stays browsable, and the one button closes the page.
    act(() => byId("paywall-plan-segment")[0]?.props.onChange("max"));
    expect(JSON.stringify(renderer.container.toJSON())).toContain("Up to 20 Bots and 200 Routines");
    act(() => byId("paywall-done")[0]?.props.onPress());
    expect(onDone).toHaveBeenCalledTimes(1);

    act(() => renderer.unmount());
  });

  it("renders read-only web billing state when already on a paid plan", () => {
    const onDone = vi.fn();
    const renderer = createRoot({ textComponentTypes: ["Text", "Button"] });
    act(() => renderer.render(<PaywallScreen currentPlan="pro" onDone={onDone} />));

    expect(
      renderer.container.queryAll(({ props }) => props.testID === "paywall-plan-segment"),
    ).toHaveLength(0);
    expect(renderer.container.queryAll(({ props }) => props.testID === "paywall-cta")).toHaveLength(
      0,
    );
    const cta = renderer.container.queryAll(({ props }) => props.testID === "paywall-done")[0];
    expect(cta?.props.children).toBe("Done");

    act(() => cta?.props.onPress());
    expect(onDone).toHaveBeenCalledTimes(1);

    act(() => renderer.unmount());
  });
});
