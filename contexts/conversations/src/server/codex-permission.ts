import { readFile, stat } from "node:fs/promises";

import { z } from "zod";

import { PERMISSION_MAX_FILES, type ConversationEntry } from "../contract/entry.ts";
import { TOOL_OUTPUT_MAX_CHARS, TOOL_OUTPUT_MAX_LINES } from "./claude-tools.ts";

// Codex's adapter for the request card (decision 0131). Its rollout records no approval, so the PermissionRequest hook
// Sigo launches it with (`codexChatHookArgs`) writes what Codex asks about to a report file, read here into the same
// `permission` entry a Chat bridge makes. Codex's input schema is `permission-request.command.input` (0.177).

type Permission = Extract<ConversationEntry, { kind: "permission" }>;

const reportSchema = z.looseObject({
  hook_event_name: z.literal("PermissionRequest"),
  session_id: z.string().min(1).max(256),
  tool_name: z.string().max(256),
  tool_input: z.unknown(),
  cwd: z.string().max(4096).optional(),
});

/** An exec request's input: the command, and the agent's reason (`network-access <target>` for network access). */
const execInputSchema = z.looseObject({
  command: z.string().min(1),
  description: z.string().optional(),
});

/** A patch request's input: the raw `*** Begin Patch` text, with no file changes worked out (hooks permission_request.rs). */
const patchInputSchema = z.looseObject({ command: z.string().min(1) });

/**
 * tui approval_overlay.rs at rust-v0.177.4. Exec: the first option approves once and Esc declines; the ones between come
 * and go with what Codex proposes, which the hook does not say, so they stay in the terminal. Network and patch
 * approvals always list the same options in the same order, so every one is offered. An MCP tool's middle options
 * (`Allow for this session`, `Always allow`) depend on the server's config, so only `Allow` and Esc (`Cancel`) are.
 */
const DECLINE = "No, and tell Codex what to do differently";
const NETWORK = "network-access ";
const NETWORK_OPTIONS = [
  { key: "1", text: "Yes, just this once" },
  { key: "2", text: "Yes, and allow this host for this conversation" },
  { key: "3", text: "Yes, and allow this host in the future" },
] as const;
const PATCH_OPTIONS = [
  { key: "1", text: "Yes, proceed" },
  { key: "2", text: "Yes, and don't ask again for these files" },
  { key: "3", text: DECLINE },
] as const;
/** `mcp__<server>__<tool>` (core tools/handlers/mcp.rs). */
const MCP_TOOL = /^mcp__(.+?)__(.+)$/;

const cut = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

type PermissionFile = NonNullable<Permission["files"]>[number];

/**
 * The files a Codex patch touches, from its `*** Begin Patch` text (apply-patch's grammar: `*** Add File:`,
 * `*** Delete File:`, `*** Update File:` then optionally `*** Move to:`, then `@@` headers and `+`/`-`/space lines).
 * Paths under `cwd` are shown relative to it; lines past the tool output budget are dropped.
 */
export function codexPatchFiles(patch: string, cwd: string | undefined): PermissionFile[] {
  const shown = (path: string) =>
    cwd && path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path;
  const files: PermissionFile[] = [];
  let budget = TOOL_OUTPUT_MAX_LINES;
  for (const line of patch.split("\n")) {
    const header = /^\*\*\* (Add|Delete|Update) File: (.+)$/.exec(line);
    if (header?.[1] && header[2]) {
      const change = header[1] === "Add" ? "add" : header[1] === "Delete" ? "delete" : "update";
      files.push({ path: cut(shown(header[2].trim()), 4096), change, lines: [] });
      continue;
    }
    const file = files.at(-1);
    const move = /^\*\*\* Move to: (.+)$/.exec(line);
    if (file && move?.[1]) file.moveTo = cut(shown(move[1].trim()), 4096);
    else if (file && budget > 0 && /^([+ -]|@@)/.test(line)) {
      file.lines.push(line.slice(0, TOOL_OUTPUT_MAX_CHARS));
      budget -= 1;
    }
  }
  return files.slice(0, PERMISSION_MAX_FILES);
}

/**
 * The request card's entry for one PermissionRequest report of conversation `sessionId`, asked at `at`. Undefined
 * for another conversation, or a request Chat cannot name the choices of: the card then offers bare keys on the
 * terminal's last lines.
 */
export function codexPermissionEntry(
  json: unknown,
  sessionId: string,
  at: Date,
): Permission | undefined {
  const report = reportSchema.safeParse(json);
  if (!report.success || report.data.session_id !== sessionId) return undefined;
  const id = `codex-permission-${at.getTime()}`;
  const base = { id, kind: "permission", toolUseId: id, at: at.toISOString() } as const;
  const { tool_name: tool, tool_input: toolInput, cwd } = report.data;
  if (tool === "apply_patch") {
    const input = patchInputSchema.safeParse(toolInput);
    const files = input.success ? codexPatchFiles(input.data.command, cwd) : [];
    if (files.length === 0) return undefined;
    return {
      ...base,
      question: "Would you like to make the following edits?",
      options: [...PATCH_OPTIONS],
      files,
    };
  }
  const mcp = MCP_TOOL.exec(tool);
  if (mcp?.[1] && mcp[2]) {
    // shortcut: the tool's arguments are not shown on the card, only in the terminal; carry them if people ask.
    return {
      ...base,
      question: cut(`Allow ${mcp[1]} to run ${mcp[2]}?`, 1024),
      options: [{ key: "1", text: "Allow" }],
      escape: "Cancel",
    };
  }
  if (tool !== "Bash") return undefined;
  const input = execInputSchema.safeParse(toolInput);
  if (!input.success) return undefined;
  const { command, description } = input.data;
  const network = description?.startsWith(NETWORK) ? description.slice(NETWORK.length) : undefined;
  return {
    ...base,
    question: cut(
      network ? `Allow network access to ${network}?` : description?.trim() || "Run this command?",
      1024,
    ),
    options: network ? [...NETWORK_OPTIONS] : [{ key: "1", text: "Yes, proceed" }],
    escape: DECLINE,
    command: cut(command, 4096),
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
