import type { BotModelReadiness } from "@sigo/bots/contract";
import { act, createElement } from "react";
import { createRoot } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

const openURL = vi.fn();

vi.mock("react-native", async () => {
  const { createElement: h } = await import("react");
  const host = (name: string) => (props: Record<string, unknown>) =>
    h(name, props, props.children as never);
  return {
    View: host("View"),
    Text: host("Text"),
    Pressable: host("Pressable"),
    Alert: { alert: vi.fn() },
    Linking: { openURL },
  };
});
vi.mock("../ui/index.ts", async () => {
  const { createElement: h } = await import("react");
  const host = (name: string) => (props: Record<string, unknown>) =>
    h(name, props, props.children as never);
  const { useCopy } = await import("../ui/infra/use-copy/useCopy.ts");
  return { Button: host("Button"), Icon: host("Icon"), useCopy };
});
vi.mock("../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({ fgTerminal: "#fff" }),
}));
const setStringAsync = vi.fn(async () => true);
vi.mock("expo-clipboard", () => ({ setStringAsync }));

const { BotModelFixCard, BotReadinessStatus } = await import("./bot-model-fix-card.tsx");

function textOf(node: { props: { children?: unknown } }): string {
  const children = node.props.children;
  return Array.isArray(children) ? children.join("") : String(children ?? "");
}

const notFound: BotModelReadiness = {
  state: "not_found",
  codingPlan: "codex",
  fix: {
    kind: "install",
    codingPlan: "codex",
    command: "npm install -g @openai/codex",
    guideUrl: "https://developers.openai.com/codex/cli",
  },
  checkedAt: 1,
};

describe("mobile Bot model fix card (IOSBotChat model axis)", () => {
  it("shows the phone copy, the install command with Copy, and Other model opening settings", async () => {
    const onOpenModelSettings = vi.fn();
    const root = createRoot();
    await act(async () => {
      root.render(
        createElement(BotModelFixCard, {
          botName: "Iris",
          runtime: "cloud",
          readiness: notFound,
          onOpenModelSettings,
          onSignIn: vi.fn(),
          signingIn: false,
        }),
      );
    });

    const texts = root.container.queryAll((node) => node.type === "Text").map(textOf);
    expect(texts).toContain("Codex is not installed");
    expect(texts).toContain("Install it on the cloud computer. Sigo notices on its own.");
    expect(texts).toContain("npm install -g @openai/codex");
    const buttons = root.container.queryAll((node) => node.type === "Button");
    expect(buttons.map(textOf)).toEqual(["Other model", "Install guide"]);

    const copy = root.container.queryAll(
      (node) => node.type === "Pressable" && node.props.accessibilityLabel === "Copy command",
    )[0];
    await act(async () => copy?.props.onPress());
    expect(setStringAsync).toHaveBeenCalledWith("npm install -g @openai/codex");
    const copyStatus = () =>
      root.container
        .queryAll((node) => node.props.testID === "bot-chat-model-fix-copy-status")
        .map(textOf);
    expect(copyStatus()).toEqual(["Copied the install command."]);
    setStringAsync.mockRejectedValueOnce(new Error("Clipboard denied"));
    await act(async () => copy?.props.onPress());
    expect(copyStatus()).toEqual(["Could not copy the command. Select it and copy it yourself."]);
    await act(async () => buttons[0]?.props.onPress());
    expect(onOpenModelSettings).toHaveBeenCalledOnce();
  });

  it("Sign in hands the coding plan to the sign-in flow", async () => {
    const onSignIn = vi.fn();
    const root = createRoot();
    await act(async () => {
      root.render(
        createElement(BotModelFixCard, {
          botName: "Iris",
          runtime: "local",
          readiness: {
            state: "sign_in_required",
            codingPlan: "codex",
            fix: { kind: "sign_in", codingPlan: "codex", command: "codex login" },
            checkedAt: 1,
          },
          onOpenModelSettings: vi.fn(),
          onSignIn,
          signingIn: false,
        }),
      );
    });
    const signIn = root.container.queryAll(
      (node) => node.type === "Button" && node.props.testID === "bot-chat-model-fix-sign_in",
    )[0];
    await act(async () => signIn?.props.onPress());
    expect(onSignIn).toHaveBeenCalledWith("codex");
  });

  it("the top bar names a readiness that is not Ready and stays quiet while Ready", async () => {
    const root = createRoot();
    await act(async () => {
      root.render(createElement(BotReadinessStatus, { readiness: notFound }));
    });
    expect(root.container.queryAll((node) => node.type === "Text").map(textOf)).toEqual([
      "Not found",
    ]);
    await act(async () => {
      root.render(
        createElement(BotReadinessStatus, {
          readiness: { state: "ready", fix: null, checkedAt: 1 },
        }),
      );
    });
    expect(root.container.queryAll((node) => node.type === "Text")).toHaveLength(0);
  });

  it("Add credit opens the provider billing URL and falls back to model settings when no URL is present", async () => {
    openURL.mockReset();
    const onOpenModelSettings = vi.fn();
    const root = createRoot();
    await act(async () => {
      root.render(
        createElement(BotModelFixCard, {
          botName: "Iris",
          runtime: "local",
          readiness: {
            state: "limit_reached",
            credentialId: "cred_anth_1",
            fix: {
              kind: "add_credit",
              credentialId: "cred_anth_1",
              providerName: "Anthropic",
              billingUrl: "https://console.anthropic.com/settings/billing",
            },
            checkedAt: 1,
          },
          onOpenModelSettings,
          onSignIn: vi.fn(),
          signingIn: false,
        }),
      );
    });

    const addCredit = root.container.queryAll(
      (node) => node.type === "Button" && node.props.testID === "bot-chat-model-fix-add_credit",
    )[0];
    expect(addCredit).toBeDefined();
    await act(async () => addCredit?.props.onPress());
    expect(openURL).toHaveBeenCalledWith("https://console.anthropic.com/settings/billing");
    expect(onOpenModelSettings).not.toHaveBeenCalled();

    // Without billingUrl, falls back cleanly to opening model settings.
    openURL.mockReset();
    await act(async () => {
      root.render(
        createElement(BotModelFixCard, {
          botName: "Iris",
          runtime: "local",
          readiness: {
            state: "limit_reached",
            credentialId: "cred_custom_1",
            fix: {
              kind: "add_credit",
              credentialId: "cred_custom_1",
              providerName: "Custom endpoint",
            },
            checkedAt: 1,
          },
          onOpenModelSettings,
          onSignIn: vi.fn(),
          signingIn: false,
        }),
      );
    });

    const fallbackBtn = root.container.queryAll(
      (node) =>
        node.type === "Button" && node.props.testID === "bot-chat-model-fix-open_model_settings",
    )[0];
    expect(fallbackBtn).toBeDefined();
    await act(async () => fallbackBtn?.props.onPress());
    expect(openURL).not.toHaveBeenCalled();
    expect(onOpenModelSettings).toHaveBeenCalledOnce();
  });
});
