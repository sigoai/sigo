import { open, readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { z } from "zod";

import type { ConversationUnavailableReason } from "../../../contract/availability.ts";
import type { ConversationEntry } from "../../../contract/entry.ts";
import { codexLineParser, codexSessionMeta, supportedCodexVersion } from "./codex-rollout.ts";

// Which conversation a Codex terminal is in (ADR-0012): Sigo launched it with a SessionStart hook that writes the hook
// input to `<reports>/<launch token>.json` (see `codexChatHookArgs`), rewritten on every conversation switch.

export type CodexConversationResolution =
  | { readonly ok: true; readonly sessionId: string; readonly transcriptPath: string }
  | { readonly ok: false; readonly reason: ConversationUnavailableReason };

const reportSchema = z.looseObject({
  session_id: z.string().min(1).max(256),
  transcript_path: z.string().startsWith("/").max(4096),
});

/** Token-shaped like the UUID Sigo labels the terminal with; a label anyone could set never becomes a path. */
const TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Where the hook of the terminal labelled `token` reports. */
export function codexReportPath(reports: string, token: string): string | undefined {
  return TOKEN.test(token) ? join(reports, `${token}.json`) : undefined;
}

/** The conversation the last SessionStart reported; undefined before the first message or for a garbled file. */
export async function readCodexReport(
  reportPath: string,
): Promise<{ readonly sessionId: string; readonly transcriptPath: string } | undefined> {
  let json: unknown;
  try {
    json = JSON.parse(await readFile(reportPath, "utf8"));
  } catch {
    return undefined;
  }
  const report = reportSchema.safeParse(json);
  return report.success
    ? { sessionId: report.data.session_id, transcriptPath: report.data.transcript_path }
    : undefined;
}

/** The first line of a rollout, or undefined when the file cannot be read. */
async function firstLine(path: string): Promise<string | undefined> {
  try {
    const handle = await open(path, "r");
    try {
      for await (const line of handle.readLines()) return line;
      return "";
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
}

export async function resolveCodexConversation(
  reportPath: string,
): Promise<CodexConversationResolution> {
  const report = await readCodexReport(reportPath);
  // Codex runs the hook only when a message is submitted, so no report means no conversation yet.
  if (!report) return { ok: false, reason: "no_conversation_for_pid" };
  const head = await firstLine(report.transcriptPath);
  if (head === undefined) return { ok: false, reason: "transcript_not_found" };
  const meta = codexSessionMeta(head);
  if (!meta) return { ok: false, reason: "unreadable_transcript" };
  if (meta.version !== undefined && !supportedCodexVersion(meta.version))
    return { ok: false, reason: "unsupported_agent_version" };
  return { ok: true, ...report };
}

/** Forks of forks deeper than this show from the deepest base found. */
const MAX_BASE_DEPTH = 8;

/**
 * The history a paginated fork carries by reference: the start of its parent's rollout, itself perhaps a fork. Empty
 * for a rollout that holds all of its history, or when the parent cannot be found.
 * shortcut: parents are looked for under the same `sessions` folder, not `archived_sessions`; look there too if
 * forks of archived conversations show without their history.
 */
export async function codexBaseHistory(
  transcriptPath: string,
  depth = 0,
): Promise<ConversationEntry[]> {
  const head = await firstLine(transcriptPath);
  const base = head === undefined ? undefined : codexSessionMeta(head)?.base;
  if (!base || depth >= MAX_BASE_DEPTH) return [];
  // Rollouts live at `sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl`.
  const sessions = resolve(transcriptPath, "../../../..");
  const names = await readdir(sessions, { recursive: true }).catch(() => []);
  const name = names.find((candidate) => candidate.endsWith(`-${base.threadId}.jsonl`));
  if (!name) return [];
  const parent = join(sessions, name);
  const before = await codexBaseHistory(parent, depth + 1);
  const bytes = await readPrefix(parent, base.endByteOffset);
  const parse = codexLineParser();
  return [
    ...before,
    ...bytes.split("\n").flatMap((line) => {
      const result = line.trim() === "" ? undefined : parse(line);
      return result?.kind === "entries" ? result.entries : [];
    }),
  ];
}

async function readPrefix(path: string, length: number): Promise<string> {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, 0);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } finally {
    await handle.close();
  }
}
