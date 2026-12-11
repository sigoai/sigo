import type { ModelAccessOverviewResponse } from "@sigo/model-access/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

const requests: Array<{ path: string; body: Record<string, unknown> }> = [];
let overview: ModelAccessOverviewResponse;

vi.mock("react-native", async () => {
  const { createElement: h } = await import("react");
  const host = (name: string) => (props: Record<string, unknown>) =>
    h(name, props, props.children as never);
  return {
    View: host("View"),
    Text: host("Text"),
    Pressable: host("Pressable"),
    Alert: { alert: vi.fn() },
    Linking: { openURL: vi.fn() },
    AppState: { addEventListener: () => ({ remove() {} }) },
  };
});
vi.mock("../ui/index.ts", async () => {
  const { createElement: h } = await import("react");
  const host = (name: string) => (props: Record<string, unknown>) =>
    h(name, props, props.children as never);
  return { Button: host("Button"), Segmented: host("Segmented") };
});
vi.mock("../environment/relay.ts", () => ({ relayConnectionFor: () => ({ id: "env-key" }) }));
vi.mock("../environment-api.ts", () => ({
  createMobileBotTransport: () => ({
    async postJson(path: string, body: Record<string, unknown>) {
      requests.push({ path, body });
      if (path === "/api/models/overview") return overview;
      if (path === "/api/models/sign-in") {
        return {
          terminal: { coreId: "core_1", address: "t-sign-in" },
          command: "claude auth login",
        };
      }
      if (path === "/api/models/cli/detect") {
        return { detectedClis: [], recommendedCodingCli: "claude-code" };
      }
      return {
        slots: { botId: "bot_1", brain: body["brain"], routineCheap: body["brain"], updatedAt: 1 },
        readiness: { state: "ready", fix: null, checkedAt: 1 },
      };
    },
  }),
}));

const { BotModelSection } = await import("./bot-model-section.tsx");

function textOf(node: { props: { children?: unknown } }): string {
  const children = node.props.children;
  return Array.isArray(children) ? children.join("") : String(children ?? "");
}

describe("mobile Bot settings, Bot model section (decision 0119)", () => {
  const onOpenTerminal = vi.fn();

  it("shows each coding plan's readiness, refreshes discovery on open, and saves a plan that is not ready", async () => {
    overview = {
      environmentId: "env_local",
      credentials: [],
      detectedClis: [],
      codingPlans: [
        {
          codingPlan: "claude-code",
          displayName: "Claude Code",
          readiness: {
            state: "sign_in_required",
            codingPlan: "claude-code",
            fix: { kind: "sign_in", codingPlan: "claude-code", command: "claude auth login" },
            checkedAt: Date.now(),
          },
        },
        {
          codingPlan: "codex",
          displayName: "Codex",
          readiness: {
            state: "not_found",
            codingPlan: "codex",
            fix: { kind: "install", codingPlan: "codex", guideUrl: "https://example.com/codex" },
            checkedAt: Date.now(),
          },
        },
      ],
      readiness: { state: "no_model", fix: { kind: "open_model_settings" }, checkedAt: Date.now() },
      quotaWindows: [],
      hostedCircuit: {
        state: "closed",
        consecutiveFailures: 0,
        openedAt: null,
        nextAttemptAt: null,
      },
      hostedConfigured: false,
    };
    const client = createTestQueryClient();
    const root = createRoot();
    await act(async () => {
      root.render(
        createElement(
          QueryClientProvider,
          { client },
          createElement(BotModelSection, {
            service: new URL("https://sigo.example"),
            environmentId: "env_local",
            botId: "bot_1",
            computerLabel: "this computer",
            onOpenTerminal,
          }),
        ),
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const texts = root.container.queryAll((node) => node.type === "Text").map(textOf);
    expect(texts).toContain("Sign in required");
    expect(texts).toContain("Not found");
    expect(texts).toContain(
      "No coding plan is ready on this computer yet. Sign in to one below, or use an API key.",
    );
    expect(texts.some((text) => text.startsWith("Checked on this computer just now"))).toBe(true);
    const buttons = root.container.queryAll((node) => node.type === "Button").map(textOf);
    expect(buttons).toEqual(["Sign in", "Install guide"]);
    expect(requests.some((request) => request.path === "/api/models/cli/detect")).toBe(true);

    const codex = root.container.queryAll(
      (node) =>
        node.props.accessibilityRole === "radio" && node.props.accessibilityLabel === "Codex",
    )[0];
    await act(async () => codex?.props.onPress());
    expect(
      requests.find((request) => request.path === "/api/models/slots/update")?.body,
    ).toMatchObject({
      botId: "bot_1",
      brain: { mode: "subscription_cli", cliKind: "codex", provider: "codex-app-server" },
    });
    // Sign in opens the terminal on the Bot's computer that runs the agent's own login command.
    const signIn = root.container.queryAll(
      (node) => node.type === "Button" && textOf(node) === "Sign in",
    )[0];
    await act(async () => signIn?.props.onPress());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(requests.find((request) => request.path === "/api/models/sign-in")?.body).toEqual({
      codingPlan: "claude-code",
    });
    expect(onOpenTerminal).toHaveBeenCalledWith(
      { environmentId: "env_local", coreId: "core_1", address: "t-sign-in" },
      "Sign in to Claude Code",
    );
  });
});
