import { createHash } from "node:crypto";

// Codex has no file naming the conversation a process is in, so Sigo launches it with a SessionStart hook that writes
// the hook input (`session_id`, `transcript_path`, `source`) to a report file for that terminal (ADR-0012). The hook
// and its trust state go in only through `-c`: the user's Codex config is never written and no review prompt shows.
// Mirrors codex-rs at rust-v0.175.0 (hooks/src/engine/discovery.rs, config/src/fingerprint.rs); recheck on upgrades.

// `-c` is the SessionFlags layer, whose synthetic path is `/<session-flags>/config.toml`; hook_key appends
// `:<event>:<group>:<handler>`.
const STATE_KEY = "/<session-flags>/config.toml:session_start:0:0";
const TIMEOUT_SEC = 10;

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, inner]) => [key, sortKeys(inner)]),
    );
  return value;
}

/** Codex's `version_for_toml`: sha256 over compact JSON with every object's keys sorted. */
export function codexConfigFingerprint(value: unknown): string {
  return `sha256:${createHash("sha256")
    .update(JSON.stringify(sortKeys(value)))
    .digest("hex")}`;
}

/** POSIX single quotes; fish reads `'\''` the same way, and the caller keeps `\` out. */
const shellQuote = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;
/** JSON string escapes are valid TOML basic-string escapes, except TOML also forbids a raw DEL. */
const tomlString = (text: string): string => JSON.stringify(text).replaceAll("\x7f", "\\u007f");

/**
 * `-c` overrides that make Codex write each SessionStart's input to `reportPath` (written beside it, then renamed, so
 * a reader never sees half a report). Undefined when the path holds a backslash or control character, which fish
 * would read differently inside single quotes.
 */
export function codexChatHookArgs(reportPath: string): readonly string[] | undefined {
  // oxlint-disable-next-line no-control-regex -- control characters are exactly what this rejects
  if (/[\\\x00-\x1f\x7f]/.test(reportPath)) return undefined;
  const temporary = shellQuote(`${reportPath}.tmp`);
  const command = `cat > ${temporary} && mv ${temporary} ${shellQuote(reportPath)}`;
  // discovery.rs hook_hash: the handler's identity; None fields are dropped and `async` is always present.
  const trusted = codexConfigFingerprint({
    event_name: "session_start",
    hooks: [{ type: "command", command, timeout: TIMEOUT_SEC, async: false }],
  });
  return [
    "-c",
    `hooks.SessionStart=[{hooks=[{type="command",command=${tomlString(command)},timeout=${TIMEOUT_SEC}}]}]`,
    // Codex splits `-c` keys on ".", and the state key holds one, so the state goes in as an inline table.
    "-c",
    `hooks.state={${tomlString(STATE_KEY)}={trusted_hash=${tomlString(trusted)}}}`,
  ];
}
