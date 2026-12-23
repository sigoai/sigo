import type { CoreLogEntryVm } from "sigo-native";

const SCOPE_LABEL: Readonly<Record<string, string>> = {
  local_core: "Local core",
  companion: "Computer connection",
  terminal_host: "Terminal Host",
  machine_target: "Remote machine",
  pane: "Terminal pane",
};

const STAGE_LABEL: Readonly<Record<string, string>> = {
  connect: "Connect",
  handshake: "Handshake",
  rpc: "RPC",
  heartbeat: "Heartbeat",
  close: "Close",
  identity: "Identity",
  select: "Select",
};

const CODE_LABEL: Readonly<Record<string, string>> = {
  timeout: "Timed out",
  closed: "Connection closed",
  connect_failed: "Connection failed",
  handshake_failed: "Handshake failed",
  protocol_error: "Protocol error",
  probe_failed: "Check failed",
  backpressure: "Backpressure limit exceeded",
  identity_changed: "Core identity changed",
  aborted: "Canceled",
  unavailable: "Unavailable",
  no_socket: "No local core socket found",
  power_suspend: "System sleep",
  power_resume: "System wake check",
  companion_exited: "Computer service stopped",
  holder_exited: "External computer service stopped",
  host_disconnected: "Terminal Host disconnected",
  restart_exhausted: "Restart limit reached",
};

const OUTCOME_LABEL: Readonly<Record<string, string>> = {
  ok: "OK",
  recovered: "Recovered",
  failed: "Failed",
  reconnecting: "Reconnecting",
  stale: "Cached",
  suspended: "Suspended",
  probing: "Probing",
  identity_changed: "Identity changed",
  selected: "Selected",
};

/** These codes only repeat the outcome beside them. */
const REDUNDANT_CODES: ReadonlySet<string> = new Set(["ok", "selected"]);

/** Local time to the second, as `14:03:07`. */
export function formatCoreLogTime(atMs: number): string {
  const at = new Date(atMs);
  return [at.getHours(), at.getMinutes(), at.getSeconds()]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
}

/** Everything after the time. A token without a label shows as the Host daemon sent it. */
export function formatCoreLogEntry(entry: CoreLogEntryVm): string {
  const parts: string[] = [];
  if (entry.scope) parts.push(SCOPE_LABEL[entry.scope] ?? entry.scope);
  if (entry.stage) parts.push(STAGE_LABEL[entry.stage] ?? entry.stage);
  if (entry.code && !REDUNDANT_CODES.has(entry.code)) {
    parts.push(CODE_LABEL[entry.code] ?? entry.code);
  }
  if (entry.outcome) parts.push(OUTCOME_LABEL[entry.outcome] ?? entry.outcome);
  if (entry.durationMs !== null) parts.push(`${entry.durationMs} ms`);
  if (entry.attempt) parts.push(`Retry #${entry.attempt}`);
  return parts.join(" · ");
}

/** How old the frozen view is, written out for a sentence. */
export function formatLostAge(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 2) return "a minute ago";
  if (minutes < 60) return `${minutes} minutes ago`;
  const hours = Math.floor(minutes / 60);
  return hours === 1 ? "an hour ago" : `${hours} hours ago`;
}
