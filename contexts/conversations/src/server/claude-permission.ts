import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import { PERMISSION_MAX_FILES, type ConversationEntry } from "../contract/entry.ts";
import { textChangeHunks } from "./acp-tools.ts";
import { TOOL_OUTPUT_MAX_CHARS, TOOL_OUTPUT_MAX_LINES } from "./claude-tools.ts";

// Claude Code's adapter for the request card's permission requests (decision 0141). Its transcript records no
// permission prompt, so the PermissionRequest hook Sigo launches it with (`claudePermissionSettings`) writes what it
// asks about to a report file, read here into the same `permission` entry a Chat bridge or Codex's hook makes. The
// hook prints nothing, so Claude Code asks exactly as it would without it (its hooks doc: exit 0 with no output is no
// decision). Checked live against Claude Code 2.1.347.

type Permission = Extract<ConversationEntry, { kind: "permission" }>;
type PermissionFile = NonNullable<Permission["files"]>[number];

/** Token-shaped like the UUID Sigo labels the terminal with; a label anyone could set never becomes a path. */
const TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Where the PermissionRequest hook of the Claude Code terminal labelled `token` reports. */
export function claudePermissionPath(reports: string, token: string): string | undefined {
  return TOKEN.test(token) ? join(reports, `claude-${token}.permission.json`) : undefined;
}

/** POSIX single quotes; fish reads `'\''` the same way. */
const shellQuote = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

/**
 * Claude Code's `--settings` with Sigo's PermissionRequest hook added: `args` are its other launch arguments, whose own
 * `--settings` (Sigo's status line, ADR-0053) the hook joins. Settings passed this way last for the session only, and
 * Claude Code runs every settings level's hooks, so the person's own still run. Undefined when the path holds a
 * backslash or control character, which a shell would read differently inside single quotes.
 */
export function claudePermissionSettings(
  args: readonly string[],
  reportPath: string,
): readonly string[] | undefined {
  // oxlint-disable-next-line no-control-regex -- control characters are exactly what this rejects
  if (/[\\\x00-\x1f\x7f]/.test(reportPath)) return undefined;
  const temporary = shellQuote(`${reportPath}.tmp`);
  // Written beside it, then renamed, so a reader never sees half a report.
  const command = `cat > ${temporary} && mv ${temporary} ${shellQuote(reportPath)}`;
  const hooks = {
    PermissionRequest: [{ matcher: "*", hooks: [{ type: "command", command, timeout: 10 }] }],
  };
  const at = args.indexOf("--settings");
  const own = at < 0 ? undefined : args[at + 1];
  let settings: Record<string, unknown> = {};
  if (own !== undefined) {
    try {
      settings = z.record(z.string(), z.unknown()).parse(JSON.parse(own));
    } catch {
      return undefined;
    }
  }
  const json = JSON.stringify({ ...settings, hooks });
  return at < 0 ? [...args, "--settings", json] : args.with(at + 1, json);
}

const reportSchema = z.looseObject({
  hook_event_name: z.literal("PermissionRequest"),
  session_id: z.string().min(1).max(256),
  tool_name: z.string().max(256),
  tool_input: z.record(z.string(), z.unknown()).optional(),
  cwd: z.string().max(4096).optional(),
});

const text = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;
const cut = (value: string, max: number) =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;
/** `mcp__<server>__<tool>`, as Claude Code names MCP tools. */
const MCP_TOOL = /^mcp__(.+?)__(.+)$/;
/** MultiEdit's `edits`: each one's old and new text, read as Edit's are. */
const editsSchema = z.array(z.looseObject({ old_string: z.unknown(), new_string: z.unknown() }));

/** An edit's lines without numbers, which a change not yet made does not know; cut to the tool output budget. */
function changeFile(path: string, before: string | undefined, after: string): PermissionFile {
  const lines = textChangeHunks(before, after)
    .flatMap((hunk) => hunk.lines)
    .slice(0, TOOL_OUTPUT_MAX_LINES)
    .map((line) => line.slice(0, TOOL_OUTPUT_MAX_CHARS));
  return { path, change: before === undefined ? "add" : "update", lines };
}

/**
 * The request card's entry for one PermissionRequest report of conversation `sessionId`, asked at `at`. Undefined
 * for another conversation, for the question tool (the card reads it from the transcript), and for a dialog whose
 * first option is not `Yes` (ExitPlanMode's plan approval): the card then offers bare keys over the terminal's lines.
 * Every dialog Claude Code draws for a tool starts with `1. Yes`, and Esc declines it as its last option `No` does;
 * the options between come and go with the rules it can propose, which its hooks doc says the report does not list.
 */
export function claudePermissionEntry(
  json: unknown,
  sessionId: string,
  at: Date,
): Permission | undefined {
  const report = reportSchema.safeParse(json);
  if (!report.success || report.data.session_id !== sessionId) return undefined;
  const { tool_name: tool, tool_input: input = {}, cwd } = report.data;
  if (tool === "AskUserQuestion" || tool === "ExitPlanMode") return undefined;
  const shown = (path: string) =>
    cut(cwd && path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path, 4096);
  const id = `claude-permission-${at.getTime()}`;
  const base = {
    id,
    kind: "permission" as const,
    toolUseId: id,
    options: [{ key: "1" as const, text: "Yes" }],
    escape: "No",
    at: at.toISOString(),
  };
  const path = text(input.file_path) ?? text(input.notebook_path);
  if (tool === "Bash") {
    const command = text(input.command);
    if (!command) return undefined;
    const question = text(input.description)?.trim() || "Run this command?";
    return { ...base, question: cut(question, 1024), command: cut(command, 4096) };
  }
  if ((tool === "Edit" || tool === "MultiEdit" || tool === "Write") && path) {
    const multi = tool === "MultiEdit" ? editsSchema.safeParse(input.edits) : undefined;
    const edits = multi?.success
      ? multi.data
      : [{ old_string: input.old_string, new_string: input.new_string }];
    const files: PermissionFile[] =
      tool === "Write"
        ? [changeFile(shown(path), undefined, text(input.content) ?? "")]
        : edits
            .slice(0, PERMISSION_MAX_FILES)
            .map((edit) =>
              changeFile(shown(path), text(edit.old_string) ?? "", text(edit.new_string) ?? ""),
            );
    const verb = tool === "Write" ? "Write to" : "Make this edit to";
    return { ...base, question: cut(`${verb} ${shown(path)}?`, 1024), files };
  }
  const mcp = MCP_TOOL.exec(tool);
  const url = tool === "WebFetch" ? text(input.url) : undefined;
  const question = mcp?.[1]
    ? `Allow ${mcp[1]} to run ${mcp[2]}?`
    : url
      ? `Fetch ${url}?`
      : path
        ? `Allow ${tool} on ${shown(path)}?`
        : `Allow ${tool}?`;
  return { ...base, question: cut(question, 1024) };
}

/** The entry for the report at `path`, dated by when the hook wrote it; undefined when there is none to read. */
export async function readClaudePermission(
  path: string,
  sessionId: string,
): Promise<Permission | undefined> {
  try {
    const [content, info] = await Promise.all([readFile(path, "utf8"), stat(path)]);
    return claudePermissionEntry(JSON.parse(content), sessionId, info.mtime);
  } catch {
    return undefined;
  }
}
