import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { decodeConversationsResponse, type ConversationsResponse } from "./contract.ts";
import {
  claudeModelLabel,
  claudeSettings,
  claudeSettingsReader,
} from "./server/agents/claude/claude-settings.ts";
import { startCodexFeed } from "./server/agents/codex/codex-feed.ts";
import {
  codexSettingCommand,
  codexSettings,
  codexSettingsReader,
} from "./server/agents/codex/codex-settings.ts";
import { createConversationChannelSession } from "./server/conversation-channel-session.ts";

const SESSION = "11111111-2222-3333-4444-555555555555";
const REF = { environmentId: "env", coreId: "core", terminalId: "t1" };

// Records as Claude Code 2.1.345 writes them (only the fields read here).
const reply = (uuid: string, model: string, effort: string) =>
  JSON.stringify({
    type: "assistant",
    uuid,
    isSidechain: false,
    effort,
    message: { model, role: "assistant", content: [{ type: "text", text: "done" }] },
  }) + "\n";
const stdout = (uuid: string, text: string) =>
  JSON.stringify({
    type: "user",
    uuid,
    isSidechain: false,
    message: { role: "user", content: `<local-command-stdout>${text}</local-command-stdout>` },
  }) + "\n";
// A `turn_context` as Codex 0.177 writes it.
const turn = (turnId: string, model: string, effort: string, profile: string) =>
  JSON.stringify({
    type: "turn_context",
    payload: {
      turn_id: turnId,
      model,
      effort,
      approval_policy: "on-request",
      active_permission_profile: { id: profile },
    },
  }) + "\n";
// What Codex 0.177 writes as soon as `/model` takes effect, with no turn.
const applied = (model: string, effort: string, profile: string) =>
  JSON.stringify({
    type: "event_msg",
    payload: {
      type: "thread_settings_applied",
      thread_settings: {
        model,
        reasoning_effort: effort,
        active_permission_profile: { id: profile },
      },
    },
  }) + "\n";
const levels = (...efforts: string[]) =>
  efforts.map((effort) => ({ effort, description: `${effort} reasoning` }));

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "agent-settings-"));
});
afterEach(() => rm(home, { recursive: true, force: true }));

describe("Claude Code settings", () => {
  it("names a model id as Claude Code does", () => {
    expect(claudeModelLabel("claude-opus-5-5")).toBe("Opus 5.5");
    expect(claudeModelLabel("claude-sonnet-4-5-20250929")).toBe("Sonnet 4.5");
    expect(claudeModelLabel("claude-opus-4-20250514")).toBe("Opus 4");
    expect(claudeModelLabel("Opus 5.5")).toBe("Opus 5.5");
  });

  it("reads the model and effort from the newest reply, and a /model or /effort from its confirmation", async () => {
    const claudeHome = join(home, ".claude");
    await mkdir(claudeHome);
    await writeFile(
      join(home, ".claude.json"),
      JSON.stringify({
        additionalModelOptionsCache: [
          {
            value: "claude-fable-5-2[1m]",
            label: "Fable",
            description: "Fable 5.2 · Most capable for your hardest and longest-running tasks",
          },
        ],
      }),
    );
    const transcript = join(home, "t.jsonl");
    await writeFile(transcript, reply("a1", "claude-opus-5-5", "high"));

    const read = claudeSettingsReader();
    const [model, effort] = await claudeSettings(claudeHome, await read(transcript));
    expect(model).toMatchObject({ id: "model", value: "opus", label: "Opus 5.5" });
    expect(model?.choices.map((choice) => choice.name)).toEqual([
      "Default",
      "Opus",
      "Sonnet",
      "Haiku",
      "Fable",
    ]);
    expect(model?.choices.at(-1)).toEqual({
      value: "claude-fable-5-2[1m]",
      name: "Fable",
      description: "Most capable for your hardest and longest-running tasks",
    });
    expect(model?.more).toEqual({ name: "More models in terminal", command: "model" });
    expect(effort).toMatchObject({ id: "effort", value: "high", note: "For this session only" });

    // Claude Code confirms both commands in its record at once, before any reply.
    await appendFile(
      transcript,
      stdout("u1", "Set model to `Fable 5.2` and saved as your default for new sessions") +
        stdout("u2", "Set effort level to max (this session only): Maximum capability"),
    );
    const [switched, raised] = await claudeSettings(claudeHome, await read(transcript));
    expect(switched).toMatchObject({ value: "claude-fable-5-2[1m]", label: "Fable 5.2" });
    expect(raised).toMatchObject({ value: "max" });
  });

  it("keeps the last Claude Code settings when Chat opens after a long tool result", async () => {
    const transcript = join(home, "t.jsonl");
    await writeFile(
      transcript,
      reply("a1", "claude-opus-5-5", "high") + stdout("u1", "x".repeat(600_000)),
    );
    expect(
      await claudeSettings(join(home, ".claude"), await claudeSettingsReader()(transcript)),
    ).toMatchObject([
      { id: "model", value: "opus" },
      { id: "effort", value: "high" },
    ]);
  });

  it("shows what Claude Code saved for new sessions until its record names the model or effort", async () => {
    const claudeHome = join(home, ".claude");
    await mkdir(claudeHome);
    const save = (settings: object) =>
      writeFile(join(claudeHome, "settings.json"), JSON.stringify(settings));
    const shown = async (recorded: { model?: string; effort?: string }) =>
      (await claudeSettings(claudeHome, recorded)).map((option) => option.value);
    await save({
      model: "opus",
      modelSettings: {
        "claude-opus-5": { effortLevel: "xhigh" },
        "claude-opus-5-5": { effortLevel: "xhigh" },
        "claude-sonnet-5-5": { effortLevel: "low" },
      },
    });
    expect(await shown({})).toEqual(["opus", "xhigh"]);
    expect(await shown({ model: "claude-sonnet-5-5" })).toEqual(["sonnet", "low"]);
    expect(await shown({ model: "Sonnet 5.5" })).toEqual(["sonnet", "low"]);
    expect(await shown({ effort: "max" })).toEqual(["opus", "max"]);
    // Saved efforts that disagree name none; no saved model is Claude Code's default.
    await save({
      modelSettings: {
        "claude-opus-5": { effortLevel: "low" },
        "claude-opus-5-5": { effortLevel: "max" },
      },
    });
    expect(await shown({})).toEqual(["default"]);
    expect(await shown({ model: "opus" })).toEqual(["opus"]);
  });

  it("shows nothing before Claude Code names a model", async () => {
    const transcript = join(home, "t.jsonl");
    await writeFile(transcript, stdout("u1", "Hello"));
    expect(
      await claudeSettings(join(home, ".claude"), await claudeSettingsReader()(transcript)),
    ).toEqual([]);
  });
});

describe("Codex settings", () => {
  async function codexHome() {
    const codex = join(home, ".codex");
    const day = join(codex, "sessions", "2026", "12", "11");
    await mkdir(day, { recursive: true });
    await writeFile(
      join(codex, "models_cache.json"),
      JSON.stringify({
        models: [
          {
            slug: "gpt-astra",
            display_name: "GPT-Astra",
            description: "Most capable.",
            visibility: "list",
            priority: 2,
            default_reasoning_level: "medium",
            supported_reasoning_levels: levels("low", "medium", "high", "xhigh"),
          },
          {
            slug: "gpt-sol",
            display_name: "GPT-Sol",
            description: "Fast.",
            visibility: "list",
            priority: 1,
            default_reasoning_level: "low",
            supported_reasoning_levels: levels("low", "medium"),
          },
          { slug: "gpt-hidden", visibility: "hide", priority: 0 },
        ],
      }),
    );
    return join(day, "rollout-2026-12-11T10-00-00-abc.jsonl");
  }

  it("lists listed models by priority, the current model's efforts, and the permission profiles", async () => {
    const rollout = await codexHome();
    await writeFile(rollout, turn("t1", "gpt-astra", "xhigh", ":workspace"));
    const current = await codexSettingsReader()(rollout);
    expect(current).toEqual({
      seen: 1,
      model: "gpt-astra",
      effort: "xhigh",
      permissions: ":workspace",
    });
    const [model, effort, permissions] = await codexSettings(rollout, current);
    expect(model?.choices.map((choice) => choice.value)).toEqual(["gpt-sol", "gpt-astra"]);
    expect(model?.value).toBe("gpt-astra");
    expect(effort?.choices.map((choice) => choice.value)).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
    ]);
    expect(permissions?.value).toBe(":workspace");
    expect(permissions?.choices.at(-1)).toMatchObject({ name: "Full Access", danger: true });
  });

  it("follows the newest settings record however far back a long turn left it, then only what is added", async () => {
    const rollout = await codexHome();
    const output = JSON.stringify({ type: "response_item", payload: { output: "x".repeat(4000) } });
    // A turn whose output runs to megabytes after its settings records.
    await writeFile(
      rollout,
      turn("t1", "gpt-sol", "low", ":workspace") + `${output}\n`.repeat(600),
    );
    const read = codexSettingsReader();
    expect(await read(rollout)).toMatchObject({ seen: 1, model: "gpt-sol", effort: "low" });
    // `/model` applied between turns; half a record still being written waits for its end.
    const record = applied("gpt-astra", "xhigh", ":read-only");
    await appendFile(rollout, record.slice(0, 40));
    expect(await read(rollout)).toMatchObject({ seen: 1, model: "gpt-sol" });
    await appendFile(rollout, record.slice(40));
    expect(await read(rollout)).toEqual({
      seen: 2,
      model: "gpt-astra",
      effort: "xhigh",
      permissions: ":read-only",
    });
  });

  it("shows Codex's configured defaults, then settings written after Chat opens without another message", async () => {
    const rollout = await codexHome();
    await writeFile(rollout, "");
    // The model's default effort fills in; a profile table does not apply until Codex is launched with it.
    await writeFile(
      join(home, ".codex", "config.toml"),
      'model = "gpt-sol"\nsandbox_mode = "read-only"\n\n[profiles.deep]\nmodel_reasoning_effort = "xhigh"\n',
    );
    const onEntries = vi.fn();
    const onConfig = vi.fn();
    const feed = await startCodexFeed({
      reportPath: join(home, "report.json"),
      sessionId: SESSION,
      transcriptPath: rollout,
      latestCount: 50,
      pollMs: 20,
      onEntries,
      onConfig,
      onUnreadable: () => undefined,
      type: async () => "sent",
    });
    try {
      expect(feed.config?.().map((option) => option.value)).toEqual([
        "gpt-sol",
        "low",
        ":read-only",
      ]);
      await appendFile(rollout, turn("t1", "gpt-astra", "high", ":workspace"));
      await vi.waitFor(
        () =>
          expect(onConfig).toHaveBeenCalledWith([
            expect.objectContaining({ id: "model", value: "gpt-astra" }),
            expect.objectContaining({ id: "effort", value: "high" }),
            expect.objectContaining({ id: "permissions", value: ":workspace" }),
          ]),
        { timeout: 2500 },
      );
      await appendFile(rollout, applied("gpt-sol", "low", ":read-only"));
      await vi.waitFor(
        () =>
          expect(feed.config?.()).toMatchObject([
            { id: "model", value: "gpt-sol" },
            { id: "effort", value: "low" },
            { id: "permissions", value: ":read-only" },
          ]),
        { timeout: 2500 },
      );
      expect(onEntries).not.toHaveBeenCalled();
    } finally {
      feed.stop();
    }
  });

  it("switches the model keeping the effort it supports, else the model's default", async () => {
    const rollout = await codexHome();
    const current = { seen: 1, model: "gpt-astra", effort: "medium", permissions: ":workspace" };
    expect(await codexSettingCommand(rollout, current, "model", "gpt-sol")).toMatchObject({
      command: "/model gpt-sol --reasoning=medium",
    });
    const deep = { ...current, effort: "xhigh" };
    expect(await codexSettingCommand(rollout, deep, "model", "gpt-sol")).toMatchObject({
      command: "/model gpt-sol --reasoning=low",
      next: { model: "gpt-sol", effort: "low" },
    });
    expect(await codexSettingCommand(rollout, current, "effort", "high")).toMatchObject({
      command: "/model gpt-astra --reasoning=high",
    });
    expect(await codexSettingCommand(rollout, current, "permissions", ":read-only")).toMatchObject({
      command: "/permissions :read-only",
    });
  });
});

describe("settings from Chat", () => {
  it("types an offered choice's command into the terminal and refuses anything else", async () => {
    const claudeHome = join(home, ".claude");
    await mkdir(join(claudeHome, "sessions"), { recursive: true });
    await mkdir(join(claudeHome, "projects", "-work"), { recursive: true });
    await writeFile(
      join(claudeHome, "sessions", "100.json"),
      JSON.stringify({ pid: 100, sessionId: SESSION }),
    );
    const transcript = join(claudeHome, "projects", "-work", `${SESSION}.jsonl`);
    await writeFile(transcript, reply("a1", "claude-opus-5-5", "high"));
    const sent: ConversationsResponse[] = [];
    const typed = vi.fn(async () => "sent" as const);
    const session = createConversationChannelSession({
      claudeHome,
      notStartedPollMs: 20,
      mayControl: () => true,
      resolveTerminal: async () => ({ app: "claude-code", pid: 100 }),
      send: typed,
      transport: {
        send: (text) => {
          const frame = decodeConversationsResponse(text);
          if (frame) sent.push(frame);
        },
        close: () => undefined,
      },
    });
    session.receive(JSON.stringify({ id: 1, op: "open", reference: REF }));
    await vi.waitFor(() => expect(sent).toContainEqual(expect.objectContaining({ op: "config" })));
    expect(sent.find((frame) => frame.op === "config")).toMatchObject({
      options: [
        { id: "model", value: "opus" },
        { id: "effort", value: "high" },
      ],
    });

    session.receive(
      JSON.stringify({ id: 1, op: "set_config", seq: 1, configId: "effort", value: "max" }),
    );
    await vi.waitFor(() => expect(sent).toContainEqual({ id: 1, op: "config_set", seq: 1 }));
    expect(typed).toHaveBeenCalledWith(REF, "/effort max", expect.anything());

    // Text that is not one of the agent's choices never reaches the terminal.
    session.receive(
      JSON.stringify({ id: 1, op: "set_config", seq: 2, configId: "model", value: "x; rm -rf" }),
    );
    await vi.waitFor(() =>
      expect(sent).toContainEqual({ id: 1, op: "config_failed", seq: 2, reason: "failed" }),
    );
    expect(typed).toHaveBeenCalledTimes(1);

    // The confirmation Claude Code writes moves the selector.
    await appendFile(transcript, stdout("u1", "Set effort level to max (this session only)"));
    await vi.waitFor(() =>
      expect(sent.findLast((frame) => frame.op === "config")).toMatchObject({
        options: [{ id: "model" }, { id: "effort", value: "max" }],
      }),
    );
    session.close();
  });
});
