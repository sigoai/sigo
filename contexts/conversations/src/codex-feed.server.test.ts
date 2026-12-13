import { spawnSync } from "node:child_process";
import { appendFile, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { ConversationEntry } from "./contract.ts";
import { startCodexFeed } from "./server/codex-feed.ts";
import { codexChatHookArgs } from "./server/codex-hook.ts";
import { codexReportPath, resolveCodexConversation } from "./server/codex-session.ts";

const TOKEN = "6f1c2e0a-3b4d-4c5e-8f70-123456789abc";
const at = "2026-12-10T09:00:00.000Z";

const line = (ordinal: number, type: string, payload: object) =>
  `${JSON.stringify({ timestamp: at, ordinal, type, payload })}\n`;
const meta = (ordinal: number, id: string, extra: object = {}) =>
  line(ordinal, "session_meta", {
    id,
    session_id: id,
    cwd: "/work",
    cli_version: "0.175.0",
    history_mode: "paginated",
    ...extra,
  });
const said = (ordinal: number, id: string, kind: "UserMessage" | "AgentMessage", text: string) =>
  line(ordinal, "event_msg", {
    type: "item_completed",
    item: { type: kind, id, content: [{ type: kind === "UserMessage" ? "text" : "Text", text }] },
  });

/** What Codex does on a hook's event: run its command from the `-c` override with the input on stdin. */
function fireHook(report: string, input: object, index: number): void {
  const args = codexChatHookArgs(report) ?? [];
  const match = /command=("(?:[^"\\]|\\.)*")/.exec(args[index] ?? "");
  const command = JSON.parse(match?.[1] ?? '""') as string;
  const run = spawnSync("/bin/sh", ["-lc", command], { input: JSON.stringify(input) });
  if (run.status !== 0) throw new Error(run.stderr.toString());
}

function fireSessionStart(report: string, input: object): void {
  fireHook(report, { hook_event_name: "SessionStart", ...input }, 1);
}

/** Codex 0.177's PermissionRequest input for running `command` (decision 0131). */
function firePermissionRequest(report: string, sessionId: string, command: string): void {
  const input = { command, description: `Run ${command}?` };
  fireHook(
    report,
    {
      hook_event_name: "PermissionRequest",
      session_id: sessionId,
      tool_name: "Bash",
      tool_input: input,
    },
    3,
  );
}

async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 3000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const texts = (entries: readonly ConversationEntry[]) =>
  entries.map((entry) => (entry.kind === "new_conversation" ? "--" : entry.text));

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

describe("Codex conversation", () => {
  async function setup() {
    const root = await mkdtemp(join(tmpdir(), "sigo-codex-"));
    const day = join(root, "sessions", "2026", "12", "10");
    const reports = join(root, "reports");
    await mkdir(day, { recursive: true });
    await mkdir(reports);
    const report = codexReportPath(reports, TOKEN);
    if (!report) throw new Error("no report path");
    const rollout = (id: string) => join(day, `rollout-2026-12-10T09-00-00-${id}.jsonl`);
    return { report, rollout };
  }

  it("has not started until Codex reports its first conversation", async () => {
    const { report } = await setup();
    expect(await resolveCodexConversation(report)).toEqual({
      ok: false,
      reason: "no_session_for_pid",
    });
  });

  it("refuses a Codex version the adapter does not declare", async () => {
    const { report, rollout } = await setup();
    await writeFile(rollout("s0"), meta(0, "s0", { cli_version: "0.160.0" }));
    fireSessionStart(report, {
      source: "startup",
      session_id: "s0",
      transcript_path: rollout("s0"),
    });
    expect(await resolveCodexConversation(report)).toEqual({
      ok: false,
      reason: "unsupported_agent_version",
    });
  });

  it("follows startup, clear, resume and fork, each behind a divider (S1)", async () => {
    const { report, rollout } = await setup();
    const first = meta(0, "s1") + said(1, "u1", "UserMessage", "first question");
    await writeFile(rollout("s1"), first + said(2, "a1", "AgentMessage", "first answer"));
    await writeFile(rollout("s2"), meta(0, "s2") + said(1, "u2", "UserMessage", "after clear"));
    // A paginated fork starts where its parent's lines end: here after the first question.
    await writeFile(
      rollout("s3"),
      meta(2, "s3", {
        forked_from_id: "s1",
        history_base: {
          thread_id: "s1",
          end_ordinal_exclusive: 2,
          end_byte_offset: Buffer.byteLength(first),
        },
      }) + said(3, "u3", "UserMessage", "in the fork"),
    );

    fireSessionStart(report, {
      source: "startup",
      session_id: "s1",
      transcript_path: rollout("s1"),
    });
    const resolved = await resolveCodexConversation(report);
    if (!resolved.ok) throw new Error(resolved.reason);
    const received: ConversationEntry[] = [];
    const feed = await startCodexFeed({
      reportPath: report,
      sessionId: resolved.sessionId,
      transcriptPath: resolved.transcriptPath,
      latestCount: 50,
      pollMs: 20,
      onEntries: (entries) => received.push(...entries),
      onUnreadable: () => undefined,
      onConfig: () => undefined,
      type: () => Promise.resolve("sent"),
    });
    stops.push(() => feed.stop());
    expect(feed.opening.conversationId).toBe("s1");
    expect(texts(feed.opening.entries)).toEqual(["first question", "first answer"]);

    await appendFile(rollout("s1"), said(3, "a1b", "AgentMessage", "one more thing"));
    await until(() => received.length === 1);

    fireSessionStart(report, { source: "clear", session_id: "s2", transcript_path: rollout("s2") });
    await until(() => received.length === 3);
    fireSessionStart(report, {
      source: "resume",
      session_id: "s1",
      transcript_path: rollout("s1"),
    });
    await until(() => received.length === 7);
    fireSessionStart(report, { source: "fork", session_id: "s3", transcript_path: rollout("s3") });
    await until(() => received.length === 10);

    expect(texts(received)).toEqual([
      "one more thing",
      "--",
      "after clear",
      "--",
      "first question",
      "first answer",
      "one more thing",
      "--",
      "first question",
      "in the fork",
    ]);
  });

  it("shows what Codex asks permission for, reported before Chat opened or while it is open (decision 0131)", async () => {
    const { report, rollout } = await setup();
    await writeFile(rollout("s1"), meta(0, "s1") + said(1, "u1", "UserMessage", "check it"));
    fireSessionStart(report, {
      source: "startup",
      session_id: "s1",
      transcript_path: rollout("s1"),
    });
    // Asked after the rollout's last entry, so it may still wait: Chat opens with it.
    firePermissionRequest(report, "s1", "pnpm check");
    const received: ConversationEntry[] = [];
    const feed = await startCodexFeed({
      reportPath: report,
      sessionId: "s1",
      transcriptPath: rollout("s1"),
      latestCount: 50,
      pollMs: 20,
      onEntries: (entries) => received.push(...entries),
      onUnreadable: () => undefined,
      onConfig: () => undefined,
      type: () => Promise.resolve("sent"),
    });
    stops.push(() => feed.stop());
    expect(feed.opening.entries.at(-1)).toMatchObject({
      kind: "permission",
      question: "Run pnpm check?",
      command: "pnpm check",
    });

    // Another conversation's report is not this one's; the next request of this one is added.
    await new Promise((resolve) => setTimeout(resolve, 20));
    firePermissionRequest(report, "s9", "rm -rf build");
    await new Promise((resolve) => setTimeout(resolve, 20));
    firePermissionRequest(report, "s1", "pnpm test");
    await until(() => received.length === 1);
    expect(received[0]).toMatchObject({ kind: "permission", command: "pnpm test" });
  });

  it("only builds report paths from a launch token Sigo made", () => {
    expect(codexReportPath("/reports", "../../etc/passwd")).toBeUndefined();
    expect(codexReportPath("/reports", TOKEN)).toBe(`/reports/${TOKEN}.json`);
  });
});
