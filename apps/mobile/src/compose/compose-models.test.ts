import type { ChatSnapshot } from "@sigo/conversations/client";
import { ChatChoiceSchema, createProto } from "@sigo/daemon-protocol";
import type { ModelOverview } from "@sigo/model-access/headless";
import { createStore } from "@sigo/state";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { chatSnapshot } from "../dev/gallery/chat-states.ts";
import { createTerminalDraftStore } from "../terminal-drafts.ts";
import {
  composeChipLabel,
  composeModelOptions,
  matchChatChoice,
  reconcileComposeEffort,
} from "./compose-models.ts";
import { sendFirstMessage } from "./send-first-message.ts";

const OVERVIEW: ModelOverview = {
  credentials: [],
  botModels: [],
  codingPlans: [],
  codingPlanChoices: [
    {
      codingPlan: "claude-code",
      models: [
        { value: "opus", name: "Opus", description: "" },
        { value: "sonnet", name: "Sonnet", description: "" },
      ],
      efforts: [
        { value: "low", name: "Low", description: "" },
        { value: "high", name: "High", description: "" },
        { value: "xhigh", name: "Extra high", description: "" },
      ],
    },
    {
      codingPlan: "codex",
      models: [
        {
          value: "gpt-6.2-sol",
          name: "GPT-6.2-Sol",
          description: "",
          efforts: [
            { value: "medium", name: "medium", description: "" },
            { value: "xhigh", name: "xhigh", description: "" },
          ],
        },
        {
          value: "gpt-6-luna",
          name: "GPT-6-Luna",
          description: "",
          efforts: [{ value: "low", name: "low", description: "" }],
        },
      ],
      efforts: [{ value: "low", name: "low", description: "" }],
    },
    {
      codingPlan: "antigravity",
      models: [],
      efforts: [{ value: "high", name: "High", description: "" }],
    },
  ],
};

describe("compose model and effort options", () => {
  it("resolves coding plan models and per-model effort levels with formatted names", () => {
    expect(composeModelOptions("claude", OVERVIEW, undefined)).toEqual({
      supported: true,
      models: [
        { value: "opus", name: "Opus" },
        { value: "sonnet", name: "Sonnet" },
      ],
      efforts: [
        { value: "low", name: "Low" },
        { value: "high", name: "High" },
        { value: "xhigh", name: "Extra high" },
      ],
    });

    const codexSol = composeModelOptions("codex", OVERVIEW, "gpt-6.2-sol");
    expect(codexSol.efforts).toEqual([
      { value: "medium", name: "Medium" },
      { value: "xhigh", name: "Extra high" },
    ]);

    const codexLuna = composeModelOptions("codex", OVERVIEW, "gpt-6-luna");
    expect(reconcileComposeEffort("xhigh", codexLuna.efforts)).toBeUndefined();
    expect(reconcileComposeEffort("low", codexLuna.efforts)).toBe("low");

    expect(composeModelOptions("antigravity", OVERVIEW, undefined)).toEqual({
      supported: true,
      models: [],
      efforts: [{ value: "high", name: "High" }],
    });
    expect(composeModelOptions("opencode", OVERVIEW, undefined)).toEqual({
      supported: false,
      models: [],
      efforts: [],
    });
    expect(composeModelOptions("shell", OVERVIEW, undefined).supported).toBe(false);
    expect(composeModelOptions("claude", undefined, undefined).supported).toBe(true);
  });

  it("shows the chosen model name on the single-row agent chip", () => {
    expect(
      composeChipLabel({ bare: false, away: false, short: "Claude", modelName: undefined }),
    ).toBe("Claude");
    expect(
      composeChipLabel({ bare: false, away: false, short: "Claude", modelName: "Opus 5.6" }),
    ).toBe("Opus 5.6");
    expect(
      composeChipLabel({ bare: false, away: true, short: "Claude", modelName: "Opus 5.6" }),
    ).toBe("");
    expect(
      composeChipLabel({ bare: true, away: false, short: "No agent", modelName: "Opus 5.6" }),
    ).toBe("No agent");
  });

  it("matches pre-selected models and efforts against live session choices", () => {
    const choice = (id: string, label: string, current = false) =>
      createProto(ChatChoiceSchema, { id, label, description: "", current });
    const claudeModels = [
      choice("Default (recommended)", "Default (recommended)", true),
      choice("Opus 5.6", "Opus 5.6"),
      choice("Sonnet 5.6", "Sonnet 5.6"),
    ];
    expect(matchChatChoice(claudeModels, { value: "opus", name: "Opus" })?.id).toBe("Opus 5.6");

    const codexModels = [choice("gpt-6.2-sol", "GPT-6.2-Sol"), choice("gpt-6-luna", "GPT-6-Luna")];
    expect(matchChatChoice(codexModels, { value: "gpt-6.2-sol", name: "GPT-6.2-Sol" })?.id).toBe(
      "gpt-6.2-sol",
    );

    const efforts = [choice("low", "Low"), choice("xhigh", "Extra high")];
    expect(matchChatChoice(efforts, { value: "xhigh", name: "Extra high" })?.id).toBe("xhigh");
  });
});

describe("first message initial model and effort settings", () => {
  const target = {
    serviceOrigin: "https://chat.test",
    environmentId: "env",
    reference: { environmentId: "env", coreId: "core", terminalId: "t1" },
  };
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("applies chosen model and effort before sending the first message, skipping already-current choices", async () => {
    const store = createStore<ChatSnapshot>(() =>
      chatSnapshot({}, { connection: "waiting", state: undefined }),
    );
    const drafts = createTerminalDraftStore();
    const order: string[] = [];
    const choice = (id: string, label: string, current = false) =>
      createProto(ChatChoiceSchema, { id, label, description: "", current });
    const chat = {
      store,
      watch: () => vi.fn(),
      readChoices: vi.fn(async (id: string) => {
        order.push(`read:${id}`);
        return id === "model"
          ? {
              choices: [choice("Opus 5.6", "Opus 5.6", false), choice("Sonnet 5.6", "Sonnet 5.6")],
              moreCommand: "",
              refusal: undefined,
            }
          : {
              choices: [choice("low", "Low"), choice("high", "High", true)],
              moreCommand: "",
              refusal: undefined,
            };
      }),
      set: vi.fn(async (id: string, value: string) => {
        order.push(`set:${id}:${value}`);
        return undefined;
      }),
      send: vi.fn(async () => {
        order.push("send");
        return undefined;
      }),
      putImage: vi.fn(async () => ({ path: "/tmp/a.png" })),
      setNotSent: vi.fn(),
    };

    const sent = sendFirstMessage({
      chat,
      agentName: "Claude Code",
      say: vi.fn(),
      drafts,
      target,
      text: "Fix the test",
      pictures: [],
      settings: {
        model: { value: "opus", name: "Opus" },
        effort: { value: "high", name: "High" },
      },
    });
    store.setState(chatSnapshot());
    await sent;

    expect(order).toEqual(["read:model", "set:model:Opus 5.6", "read:effort", "send"]);
    expect(drafts.get(target, "chat")).toBe("");
  });

  it("keeps the draft without sending if applying settings rejects due to disconnect", async () => {
    const store = createStore<ChatSnapshot>(() =>
      chatSnapshot({}, { connection: "waiting", state: undefined }),
    );
    const drafts = createTerminalDraftStore();
    const chat = {
      store,
      watch: () => vi.fn(),
      readChoices: vi.fn(async () => {
        throw new Error("Disconnected");
      }),
      set: vi.fn(async () => undefined),
      send: vi.fn(async () => undefined),
      putImage: vi.fn(async () => ({ path: "/tmp/a.png" })),
      setNotSent: vi.fn(),
    };

    const sent = sendFirstMessage({
      chat,
      agentName: "Claude Code",
      say: vi.fn(),
      drafts,
      target,
      text: "Fix the test",
      pictures: [],
      settings: { model: { value: "opus", name: "Opus" } },
    });
    store.setState(chatSnapshot());
    await sent;

    expect(chat.send).not.toHaveBeenCalled();
    expect(drafts.get(target, "chat")).toBe("Fix the test");
  });
});
