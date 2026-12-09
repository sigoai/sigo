import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import type { ConversationUnavailableReason } from "../contract/availability.ts";

export type ClaudeConversationResolution =
  | { readonly ok: true; readonly sessionId: string; readonly transcriptPath: string }
  | { readonly ok: false; readonly reason: ConversationUnavailableReason };

const sessionFileSchema = z.looseObject({
  // Session ids are UUIDs; the strict shape also keeps the id safe to use as a file name.
  sessionId: z.string().regex(/^[0-9a-fA-F-]{8,64}$/),
  // Only used to find project commands, so an odd value is dropped rather than failing the session.
  cwd: z.string().startsWith("/").max(4096).optional().catch(undefined),
});

export type ClaudeSessionFile =
  | { readonly ok: true; readonly sessionId: string; readonly cwd: string | undefined }
  | { readonly ok: false; readonly reason: ConversationUnavailableReason };

/** A missing file or directory is an expected answer here; anything else (permissions, I/O) is a real failure. */
function isMissing(error: unknown): boolean {
  const code = error instanceof Error && "code" in error ? error.code : undefined;
  return code === "ENOENT" || code === "ENOTDIR";
}

async function exists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch (error: unknown) {
    if (isMissing(error)) return false;
    throw error;
  }
}

/** Claude Code's file for the session running as `pid`: its conversation id and the folder it works in. */
export async function readClaudeSessionFile(
  claudeHome: string,
  pid: number | undefined,
): Promise<ClaudeSessionFile> {
  if (pid === undefined || !Number.isInteger(pid) || pid <= 0) {
    return { ok: false, reason: "no_foreground_process" };
  }
  let raw: string;
  try {
    raw = await readFile(join(claudeHome, "sessions", `${pid}.json`), "utf8");
  } catch (error: unknown) {
    // Claude is not running under this pid (or has not written its file yet).
    if (isMissing(error)) return { ok: false, reason: "no_session_for_pid" };
    throw error;
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { ok: false, reason: "invalid_session_file" };
  }
  const parsed = sessionFileSchema.safeParse(json);
  if (!parsed.success) return { ok: false, reason: "invalid_session_file" };
  return { ok: true, sessionId: parsed.data.sessionId, cwd: parsed.data.cwd };
}

/**
 * Exact mapping only (ADR-0012): foreground pid -> ~/.claude/sessions/<pid>.json -> sessionId ->
 * projects/<dir>/<sessionId>.jsonl. Never guesses by directory or time.
 */
export async function resolveClaudeConversation(options: {
  readonly claudeHome: string;
  readonly pid: number | undefined;
}): Promise<ClaudeConversationResolution> {
  const { claudeHome } = options;
  const session = await readClaudeSessionFile(claudeHome, options.pid);
  if (!session.ok) return session;
  const { sessionId } = session;

  let projectDirs: string[];
  try {
    projectDirs = await readdir(join(claudeHome, "projects"));
  } catch (error: unknown) {
    if (isMissing(error)) return { ok: false, reason: "transcript_not_found" };
    throw error;
  }
  for (const dir of projectDirs) {
    const transcriptPath = join(claudeHome, "projects", dir, `${sessionId}.jsonl`);
    if (await exists(transcriptPath)) return { ok: true, sessionId, transcriptPath };
  }
  return { ok: false, reason: "transcript_not_found" };
}
