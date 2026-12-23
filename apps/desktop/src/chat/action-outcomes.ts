// Typed results of `SigoChat` actions, as `sigo-conversation-client` serializes them.

const SEND_FAILURES = [
  "blocked",
  "forbidden",
  "unavailable",
  "not_open",
  "has_draft",
  "unknown",
] as const;
const ANSWER_FAILURES = ["stale", "forbidden", "unavailable", "not_open", "unknown"] as const;
const STOP_FAILURES = ["not_stopped", "forbidden", "unavailable", "not_open", "unknown"] as const;
const IMAGE_FAILURES = ["forbidden", "invalid", "unavailable", "not_open", "failed"] as const;
const CONFIG_FAILURES = ["forbidden", "unavailable", "not_open", "failed", "unknown"] as const;

/** The action did not happen: `title` says so, and `message` says why or names the next step. */
export interface ChatActionFailure<Reason extends string> {
  readonly status: "failed";
  readonly reason: Reason;
  readonly title: string;
  readonly message: string;
}

export type ChatSendOutcome =
  | { readonly status: "sent" }
  | { readonly status: "has_draft" }
  | ChatActionFailure<(typeof SEND_FAILURES)[number]>;

export type ChatAnswerOutcome =
  | { readonly status: "answered" }
  | ChatActionFailure<(typeof ANSWER_FAILURES)[number]>;

export type ChatStopOutcome =
  /** `handedBack` is the message the agent put back because Stop came before its answer. */
  | { readonly status: "stopped"; readonly handedBack: string | null }
  | ChatActionFailure<(typeof STOP_FAILURES)[number]>;

export type ChatConfigOutcome =
  | { readonly status: "set" }
  | ChatActionFailure<(typeof CONFIG_FAILURES)[number]>;

export type ChatImageFailure = ChatActionFailure<(typeof IMAGE_FAILURES)[number]>;

export type ChatImageOutcome =
  /** `path` is quoted for the terminal's shell already. */
  | { readonly status: "uploaded"; readonly path: string }
  | { readonly status: "cancelled" }
  | ChatImageFailure;

function parseRecord(json: string): Record<string, unknown> {
  const value: unknown = JSON.parse(json);
  if (typeof value !== "object" || value === null) throw new Error("Chat outcome is not an object");
  return { ...value };
}

function parseFailure<Reason extends string>(
  value: Record<string, unknown>,
  reasons: readonly Reason[],
): ChatActionFailure<Reason> {
  const reason = reasons.find((known) => known === value.reason);
  const { title, message } = value;
  if (
    value.status !== "failed" ||
    reason === undefined ||
    typeof title !== "string" ||
    typeof message !== "string"
  ) {
    throw new Error("Unknown Chat outcome");
  }
  return { status: "failed", reason, title, message };
}

export function parseSendOutcome(json: string): ChatSendOutcome {
  const value = parseRecord(json);
  if (value.status === "sent" || value.status === "has_draft") return { status: value.status };
  return parseFailure(value, SEND_FAILURES);
}

export function parseAnswerOutcome(json: string): ChatAnswerOutcome {
  const value = parseRecord(json);
  return value.status === "answered"
    ? { status: "answered" }
    : parseFailure(value, ANSWER_FAILURES);
}

export function parseStopOutcome(json: string): ChatStopOutcome {
  const value = parseRecord(json);
  if (value.status !== "stopped") return parseFailure(value, STOP_FAILURES);
  return {
    status: "stopped",
    handedBack: typeof value.handedBack === "string" ? value.handedBack : null,
  };
}

export function parseConfigOutcome(json: string): ChatConfigOutcome {
  const value = parseRecord(json);
  return value.status === "set" ? { status: "set" } : parseFailure(value, CONFIG_FAILURES);
}

export function parseImageOutcome(json: string): ChatImageOutcome {
  const value = parseRecord(json);
  if (value.status === "cancelled") return { status: "cancelled" };
  return value.status === "uploaded" && typeof value.path === "string"
    ? { status: "uploaded", path: value.path }
    : parseFailure(value, IMAGE_FAILURES);
}
