import { StatusCode, type Trailer } from "./gen/index.ts";

export const UPDATE_CLIENT_DOMAIN_CODE = "update_client";
export const UPDATE_DAEMON_DOMAIN_CODE = "update_daemon";
export const APPROVAL_REQUIRED_DOMAIN_CODE = "approval_required";
export const RUNTIME_UNAVAILABLE_DOMAIN_CODE = "runtime_unavailable";
export const BOT_NOT_FOUND_DOMAIN_CODE = "bot_not_found";
export const BOT_PAUSED_DOMAIN_CODE = "bot_paused";
export const BOT_STOP_PENDING_DOMAIN_CODE = "bot_stop_pending";
export const MODEL_NOT_READY_DOMAIN_CODE = "model_not_ready";
export const DECISION_NOT_FOUND_DOMAIN_CODE = "decision_not_found";
export const BOT_CONVERSATION_VERSION_MISMATCH_DOMAIN_CODE = "bot_conversation_version_mismatch";
export const INVALID_REQUEST_DOMAIN_CODE = "invalid_request";
export const INVALID_SCHEDULE_DOMAIN_CODE = "invalid_schedule";
export const PROPOSAL_NOT_FOUND_DOMAIN_CODE = "proposal_not_found";
export const ROUTINE_NOT_FOUND_DOMAIN_CODE = "routine_not_found";
export const VERSION_CONFLICT_DOMAIN_CODE = "version_conflict";
export const CORE_UNAVAILABLE_DOMAIN_CODE = "core_unavailable";
export const LAYOUT_UNAVAILABLE_DOMAIN_CODE = "layout_unavailable";
export const CONTROL_DENIED_DOMAIN_CODE = "control_denied";
export const OUTCOME_UNKNOWN_DOMAIN_CODE = "outcome_unknown";
export const UNSUPPORTED_INTENT_DOMAIN_CODE = "unsupported_intent";
export const OWNER_ONLY_DOMAIN_CODE = "owner_only";
export const DEVICE_ONLY_DOMAIN_CODE = "device_only";
export const CONNECTION_NOT_FOUND_DOMAIN_CODE = "connection_not_found";
export const AUTH_FAILED_DOMAIN_CODE = "auth_failed";
export const MANIFEST_CHANGED_DURING_REVIEW_DOMAIN_CODE = "manifest_changed_during_review";
export const INVALID_OAUTH_STATE_DOMAIN_CODE = "invalid_oauth_state";
export const UPSTREAM_ERROR_DOMAIN_CODE = "upstream_error";
export const TERMINAL_UNAVAILABLE_DOMAIN_CODE = "terminal_unavailable";
export const PREVIEW_UNAVAILABLE_DOMAIN_CODE = "preview_unavailable";
export const DELIVERY_UNAVAILABLE_DOMAIN_CODE = "delivery_unavailable";
export const NOT_FOUND_DOMAIN_CODE = "not_found";
export const HASH_MISMATCH_DOMAIN_CODE = "hash_mismatch";
export const DECRYPTION_FAILED_DOMAIN_CODE = "decryption_failed";
export const INVALID_BUNDLE_DOMAIN_CODE = "invalid_bundle";
export const TASK_NOT_FOUND_DOMAIN_CODE = "task_not_found";
export const DELEGATED_ANSWER_NOT_FOUND_DOMAIN_CODE = "delegated_answer_not_found";
export const PROOF_NOT_FOUND_DOMAIN_CODE = "proof_not_found";
export const SKILL_NOT_FOUND_DOMAIN_CODE = "skill_not_found";
export const OFFICIAL_SKILL_READ_ONLY_DOMAIN_CODE = "official_skill_read_only";
export const CHECKOUT_SKILL_READ_ONLY_DOMAIN_CODE = "checkout_skill_read_only";
export const SLUG_CONFLICT_DOMAIN_CODE = "slug_conflict";
export const INVALID_SKILL_DOMAIN_CODE = "invalid_skill";

export class DaemonRpcError extends Error {
  readonly status: StatusCode;
  readonly domainCode: string;
  readonly rpcMessage: string;
  readonly details: Readonly<Record<string, string>>;

  constructor(
    status: StatusCode,
    domainCode: string,
    message: string,
    details: Readonly<Record<string, string>> = {},
  ) {
    const label = domainCode ? `${domainCode}: ${message}` : message || `RPC error (${status})`;
    super(label);
    this.name = "DaemonRpcError";
    this.status = status;
    this.domainCode = domainCode;
    this.rpcMessage = message;
    this.details = { ...details };
  }

  static fromTrailer(trailer: Trailer): DaemonRpcError {
    return new DaemonRpcError(trailer.status, trailer.domainCode, trailer.message, trailer.details);
  }
}

/** Recognizes the error by name, so it also matches when the caller's client came from another copy of this module. */
export function isDaemonRpcError(error: unknown): error is DaemonRpcError {
  return (
    error instanceof DaemonRpcError ||
    (error instanceof Error &&
      error.name === "DaemonRpcError" &&
      "status" in error &&
      "domainCode" in error)
  );
}
