import { open, readdir } from "node:fs/promises";
import { basename, join } from "node:path";

import {
  CONVERSATIONS_MAX_COMMANDS,
  conversationCommandSchema,
  type ConversationCommand,
} from "../../../contract.ts";
import { readClaudeSessionFile } from "./claude-session.ts";

// Claude Code's slash commands for the Chat composer's `/` menu: the built-ins, then the user's own commands
// (`.claude/commands/**/*.md`) and skills (`.claude/skills/<name>/SKILL.md`), from the agent's folder first, then
// from ~/.claude. shortcut: plugin commands and skills are left out; add them from ~/.claude/plugins when asked for.

/**
 * Built-ins worth offering. `terminal` ones open a dialog in the terminal, which Chat cannot show.
 * shortcut: a hand-kept list; review it when Claude Code adds or renames commands.
 */
export const CLAUDE_BUILT_IN_COMMANDS: readonly ConversationCommand[] = [
  { name: "clear", description: "Start a new conversation" },
  { name: "compact", description: "Summarize the conversation to free up context" },
  { name: "init", description: "Write a CLAUDE.md about this codebase" },
  { name: "review", description: "Review a pull request" },
  { name: "security-review", description: "Check the changes on this branch for security issues" },
  { name: "pr-comments", description: "Read the comments on a pull request" },
  { name: "model", description: "Choose the model", terminal: true },
  { name: "resume", description: "Resume an earlier conversation", terminal: true },
  {
    name: "rewind",
    description: "Go back to an earlier point in the conversation",
    terminal: true,
  },
  { name: "context", description: "Show how much context is used", terminal: true },
  { name: "cost", description: "Show what this conversation cost", terminal: true },
  { name: "status", description: "Show version, model and account", terminal: true },
  { name: "config", description: "Open settings", terminal: true },
  { name: "permissions", description: "Manage tool permissions", terminal: true },
  { name: "memory", description: "Edit memory files", terminal: true },
  { name: "agents", description: "Manage subagents", terminal: true },
  { name: "mcp", description: "Manage MCP servers", terminal: true },
  { name: "hooks", description: "Manage hooks", terminal: true },
  { name: "doctor", description: "Check the installation", terminal: true },
  { name: "help", description: "Show help", terminal: true },
];

/** Enough of a file for its front matter and first line. */
const HEAD_BYTES = 8 * 1024;
const DESCRIPTION_CHARS = 300;

/** The commands Claude Code running as `pid` takes: built-ins first, then the user's own by name. */
export async function listClaudeCommands(
  claudeHome: string,
  pid: number | undefined,
): Promise<ConversationCommand[]> {
  const session = await readClaudeSessionFile(claudeHome, pid).catch(() => undefined);
  const project = session?.ok && session.cwd ? join(session.cwd, ".claude") : undefined;
  const names = new Set(CLAUDE_BUILT_IN_COMMANDS.map((command) => command.name));
  const own: ConversationCommand[] = [];
  for (const folder of project ? [project, claudeHome] : [claudeHome]) {
    const found = [...(await commandFiles(folder)), ...(await skillFiles(folder))];
    for (const command of found) {
      // A built-in, or the project's own command, wins over a later one of the same name.
      if (names.has(command.name)) continue;
      names.add(command.name);
      own.push(command);
    }
  }
  own.sort((a, b) => a.name.localeCompare(b.name));
  return [...CLAUDE_BUILT_IN_COMMANDS, ...own].slice(0, CONVERSATIONS_MAX_COMMANDS);
}

async function commandFiles(folder: string): Promise<ConversationCommand[]> {
  const dir = join(folder, "commands");
  // A folder that is missing or unreadable just has no commands.
  const paths = await readdir(dir, { recursive: true }).catch(() => []);
  const commands = await Promise.all(
    paths
      .filter((path) => path.endsWith(".md"))
      .slice(0, CONVERSATIONS_MAX_COMMANDS)
      .map(async (path) => {
        const head = await readHead(join(dir, path));
        return head === undefined ? undefined : toCommand(basename(path, ".md"), head);
      }),
  );
  return commands.filter((command) => command !== undefined);
}

async function skillFiles(folder: string): Promise<ConversationCommand[]> {
  const dir = join(folder, "skills");
  const names = await readdir(dir).catch(() => []);
  const skills = await Promise.all(
    names.slice(0, CONVERSATIONS_MAX_COMMANDS).map(async (name) => {
      const head = await readHead(join(dir, name, "SKILL.md"));
      if (head === undefined) return undefined;
      const fields = frontMatter(head).fields;
      // A skill only the model may use is not a command the user types.
      if (fields.get("user-invocable") === "false") return undefined;
      return toCommand(fields.get("name") || name, head);
    }),
  );
  return skills.filter((skill) => skill !== undefined);
}

/** A command named `name` described by its file: front matter `description`, else its first line. */
function toCommand(name: string, head: string): ConversationCommand | undefined {
  const { fields, body } = frontMatter(head);
  const firstLine = body
    .split("\n")
    .map((line) => line.replace(/^#+\s*/, "").trim())
    .find(Boolean);
  const text = (fields.get("description") || firstLine || "")
    // oxlint-disable-next-line no-control-regex -- Control characters never belong in a one-line description
    .replace(/[\u0000-\u001f\u007f\s]+/g, " ")
    .trim();
  const description =
    text.length > DESCRIPTION_CHARS ? `${text.slice(0, DESCRIPTION_CHARS - 1)}…` : text;
  const parsed = conversationCommandSchema.safeParse({ name, description });
  return parsed.success ? parsed.data : undefined;
}

/**
 * The `key: value` lines of a file's YAML front matter (folded `>` and `|` values joined into one line), and the text
 * after it. shortcut: not a YAML parser; enough for the flat front matter commands and skills use.
 */
export function frontMatter(head: string): { fields: Map<string, string>; body: string } {
  const fields = new Map<string, string>();
  if (!/^---\r?\n/.test(head)) return { fields, body: head };
  const end = head.search(/\r?\n---(\r?\n|$)/);
  const lines = head.slice(head.indexOf("\n") + 1, end < 0 ? undefined : end).split(/\r?\n/);
  let key: string | undefined;
  for (const line of lines) {
    const field = /^([\w-]+):\s*(.*)$/.exec(line);
    if (field?.[1] !== undefined) {
      key = field[1];
      const value = (field[2] ?? "").trim();
      fields.set(key, /^[>|][-+]?$/.test(value) ? "" : value.replace(/^(["'])(.*)\1$/, "$2"));
    } else if (key && /^\s+\S/.test(line)) {
      fields.set(key, `${fields.get(key) ?? ""} ${line.trim()}`.trim());
    }
  }
  const body = end < 0 ? "" : head.slice(end).replace(/^\r?\n---\r?\n?/, "");
  return { fields, body };
}

/** The first bytes of a file, or undefined when it cannot be read (missing, a folder, no permission). */
async function readHead(path: string): Promise<string | undefined> {
  try {
    const file = await open(path, "r");
    try {
      const buffer = Buffer.alloc(HEAD_BYTES);
      const { bytesRead } = await file.read(buffer, 0, HEAD_BYTES, 0);
      return buffer.subarray(0, bytesRead).toString("utf8");
    } finally {
      await file.close();
    }
  } catch {
    // Unreadable entries are skipped: the menu just lists fewer commands.
    return undefined;
  }
}
