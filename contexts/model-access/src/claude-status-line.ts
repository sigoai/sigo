import { z } from "zod";

/**
 * Where Sigo's Claude Code status line keeps the latest input, relative to `$HOME` on the machine running the agent
 * (ADR-0052). `claude-code.json` holds the latest input with `rate_limits`; `claude-code.unreported.json` the latest without.
 */
export const CLAUDE_LIMITS_DIRECTORY = ".sigo/agent-limits" as const;

/** A `statusLine` value from Claude Code settings; keys other than `command` pass through unchanged. */
export interface ClaudeStatusLine {
  readonly command: string;
  readonly [key: string]: unknown;
}

const statusLineSchema: z.ZodType<ClaudeStatusLine> = z.looseObject({
  type: z.literal("command"),
  command: z.string().min(1).max(16_384),
});

const settingsSchema = z.looseObject({ statusLine: z.unknown().optional() });

/** POSIX single quoting for `sh`, `bash`, and `zsh`. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * The person's own status line from Claude Code settings texts in precedence order (project local, project, user),
 * `undefined` entries being missing files. Returns null when none sets one, and `undefined` when a file cannot be read
 * as settings, so the caller launches Claude Code unchanged instead of guessing.
 */
export function userClaudeStatusLine(
  settingsTexts: readonly (string | undefined)[],
): ClaudeStatusLine | null | undefined {
  for (const text of settingsTexts) {
    if (text === undefined) continue;
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return undefined;
    }
    const settings = settingsSchema.safeParse(json);
    if (!settings.success) return undefined;
    if (settings.data.statusLine === undefined) continue;
    const statusLine = statusLineSchema.safeParse(settings.data.statusLine);
    return statusLine.success ? statusLine.data : undefined;
  }
  return null;
}

/**
 * The status line command Sigo gives the Claude Code it launches (ADR-0052): it saves the input Claude Code passes,
 * then runs the person's own status line on the same input and prints its output unchanged. If saving fails, the
 * person's command still gets the original input.
 */
export function claudeStatusLineCommand(own: ClaudeStatusLine | null): string {
  const run = own ? `sh -c ${shellQuote(own.command)}` : ":";
  const script = [
    `d="$HOME/${CLAUDE_LIMITS_DIRECTORY}"; t="$d/.input.$$"`,
    `if (umask 077 && mkdir -p "$d" && cat > "$t") 2>/dev/null; then`,
    `  if grep -q '"rate_limits"' "$t"; then f=claude-code.json; else f=claude-code.unreported.json; fi`,
    `  (umask 077; { date +%s && cat "$t"; } > "$d/.$f.$$" && mv -f "$d/.$f.$$" "$d/$f") 2>/dev/null`,
    `  ${run} < "$t"; s=$?; rm -f "$t"; exit $s`,
    "fi",
    run,
  ].join("\n");
  return `sh -c ${shellQuote(script)}`;
}

const SETTINGS_MARKER = "sigo-claude-settings:";

/**
 * POSIX `sh` script, run with the launch directory as `$1`, that prints Claude Code's settings files in precedence
 * order (project local, project, user), each after a marker line saying whether the file exists.
 */
export const CLAUDE_SETTINGS_SCRIPT: string = [
  `for f in "\${1:-/nonexistent}/.claude/settings.local.json" "\${1:-/nonexistent}/.claude/settings.json" "\${CLAUDE_CONFIG_DIR:-$HOME/.claude}/settings.json"; do`,
  `  if [ -e "$f" ]; then printf '\\n${SETTINGS_MARKER}present\\n'; cat "$f" || exit 1`,
  `  else printf '\\n${SETTINGS_MARKER}absent\\n'; fi`,
  "done",
].join("\n");

/**
 * Claude Code's launch arguments for `CLAUDE_SETTINGS_SCRIPT`'s output, or `undefined` to start it unchanged because
 * the person's status line could not be determined.
 */
export function claudeArgsFromSettings(stdout: string): readonly string[] | undefined {
  const files = stdout.split(`\n${SETTINGS_MARKER}`).slice(1);
  if (files.length !== 3) return undefined;
  const texts = files.map((file) => (file.startsWith("present\n") ? file.slice(8) : undefined));
  const own = userClaudeStatusLine(texts);
  return own === undefined ? undefined : claudeLaunchArgs(own);
}

/**
 * Arguments that start Claude Code with Sigo's status line for this session only (`--settings` sits above
 * user and project settings and below managed settings). Sigo never writes Claude Code's settings files.
 */
export function claudeLaunchArgs(own: ClaudeStatusLine | null): readonly string[] {
  const statusLine = { ...own, type: "command", command: claudeStatusLineCommand(own) };
  return ["--settings", JSON.stringify({ statusLine })];
}
