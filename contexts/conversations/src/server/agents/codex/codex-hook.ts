import { createHash } from "node:crypto";

// Codex has no file naming the conversation a process is in, so Sigo launches it with a SessionStart hook that writes
// the hook input (`session_id`, `transcript_path`, `source`) to a report file for that terminal (ADR-0012). Its
// rollout records no approval either, so a PermissionRequest hook writes what Codex asks about (`tool_name`,
// `tool_input`) beside it (decision 0131). Both only report: they print nothing, so Codex decides as it would without
// them. Hooks and their trust state go in only through `-c`: the user's Codex config is never written and no review
// prompt shows. Mirrors codex-rs at rust-v0.175.0 (hooks/src/engine/discovery.rs, config/src/fingerprint.rs) and the
// PermissionRequest input schema of 0.177; recheck on upgrades.

// `-c` is the SessionFlags layer, whose synthetic path is `/<session-flags>/config.toml`; hook_key appends
// `:<event>:<group>:<handler>`.
const STATE_PREFIX = "/<session-flags>/config.toml";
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

/** Where the PermissionRequest hook of the terminal whose SessionStart reports to `reportPath` writes. */
export function codexPermissionPath(reportPath: string): string {
  return reportPath.replace(/(\.json)?$/, ".permission.json");
}

/**
 * `-c` overrides that make Codex write each SessionStart's input to `reportPath`, and each PermissionRequest's to
 * `codexPermissionPath(reportPath)` (written beside it, then renamed, so a reader never sees half a report). Undefined
 * when the path holds a backslash or control character, which fish would read differently inside single quotes.
 */
export function codexChatHookArgs(reportPath: string): readonly string[] | undefined {
  // oxlint-disable-next-line no-control-regex -- control characters are exactly what this rejects
  if (/[\\\x00-\x1f\x7f]/.test(reportPath)) return undefined;
  const hooks = [
    { event: "SessionStart", key: "session_start", path: reportPath },
    {
      event: "PermissionRequest",
      key: "permission_request",
      path: codexPermissionPath(reportPath),
    },
  ].map(({ event, key, path }) => {
    const temporary = shellQuote(`${path}.tmp`);
    const command = `cat > ${temporary} && mv ${temporary} ${shellQuote(path)}`;
    // discovery.rs hook_hash: the handler's identity; None fields are dropped and `async` is always present.
    const trusted = codexConfigFingerprint({
      event_name: key,
      hooks: [{ type: "command", command, timeout: TIMEOUT_SEC, async: false }],
    });
    return {
      override: `hooks.${event}=[{hooks=[{type="command",command=${tomlString(command)},timeout=${TIMEOUT_SEC}}]}]`,
      state: `${tomlString(`${STATE_PREFIX}:${key}:0:0`)}={trusted_hash=${tomlString(trusted)}}`,
    };
  });
  return [
    ...hooks.flatMap(({ override }) => ["-c", override]),
    // Codex splits `-c` keys on ".", and the state keys hold one, so the state goes in as an inline table.
    "-c",
    `hooks.state={${hooks.map(({ state }) => state).join(",")}}`,
  ];
}
