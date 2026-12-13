import { readFile, stat } from "node:fs/promises";

import { z } from "zod";

import type { ConversationEntry } from "../contract/entry.ts";

// Codex's adapter for the request card (decision 0131). Its rollout records no approval, so the PermissionRequest hook
// Sigo launches it with (`codexChatHookArgs`) writes what Codex asks about to a report file, read here into the same
// `permission` entry a Chat bridge makes. Codex's input schema is `permission-request.command.input` (0.177).

type Permission = Extract<ConversationEntry, { kind: "permission" }>;

const reportSchema = z.looseObject({
  hook_event_name: z.literal("PermissionRequest"),
  session_id: z.string().min(1).max(256),
  tool_name: z.string().max(256),
  tool_input: z.unknown(),
});

/** An exec request's input: the command, and the agent's reason (`network-access <target>` for network access). */
const execInputSchema = z.looseObject({
  command: z.string().min(1),
  description: z.string().optional(),
});

/**
 * tui approval_overlay.rs: the first option approves once and Esc declines, in every exec and network approval; the
 * ones between (`don't ask again …`) come and go with what Codex proposes, which the hook does not say. So only these
 * two are offered, and the rest stay in the terminal.
 */
const DECLINE = "No, and tell Codex what to do differently";
const NETWORK = "network-access ";

const cut = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

/**
 * The request card's entry for one PermissionRequest report of conversation `sessionId`, asked at `at`. Undefined
 * for another conversation, or a request whose options Chat cannot name safely (patches, MCP tools): the card then
 * offers bare keys on the terminal's last lines.
 */
export function codexPermissionEntry(
  json: unknown,
  sessionId: string,
  at: Date,
): Permission | undefined {
  const report = reportSchema.safeParse(json);
  if (!report.success || report.data.session_id !== sessionId || report.data.tool_name !== "Bash")
    return undefined;
  const input = execInputSchema.safeParse(report.data.tool_input);
  if (!input.success) return undefined;
  const { command, description } = input.data;
  const id = `codex-permission-${at.getTime()}`;
  const network = description?.startsWith(NETWORK) ? description.slice(NETWORK.length) : undefined;
  return {
    id,
    kind: "permission",
    toolUseId: id,
    question: cut(
      network ? `Allow network access to ${network}?` : description?.trim() || "Run this command?",
      1024,
    ),
    options: [{ key: "1", text: network ? "Yes, just this once" : "Yes, proceed" }],
    escape: DECLINE,
    command: cut(command, 4096),
    at: at.toISOString(),
  };
}

/** The entry for the report at `path`, dated by when the hook wrote it; undefined when there is none to read. */
export async function readCodexPermission(
  path: string,
  sessionId: string,
): Promise<Permission | undefined> {
  try {
    const [text, info] = await Promise.all([readFile(path, "utf8"), stat(path)]);
    return codexPermissionEntry(JSON.parse(text), sessionId, info.mtime);
  } catch {
    return undefined;
  }
}
