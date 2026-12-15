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
export const CONNECTION_NOT_FOUND_DOMAIN_CODE = "connection_not_found";
export const AUTH_FAILED_DOMAIN_CODE = "auth_failed";
export const MANIFEST_CHANGED_DURING_REVIEW_DOMAIN_CODE = "manifest_changed_during_review";
export const INVALID_OAUTH_STATE_DOMAIN_CODE = "invalid_oauth_state";
export const UPSTREAM_ERROR_DOMAIN_CODE = "upstream_error";
export const TERMINAL_UNAVAILABLE_DOMAIN_CODE = "terminal_unavailable";
export const PREVIEW_UNAVAILABLE_DOMAIN_CODE = "preview_unavailable";
export const DELIVERY_UNAVAILABLE_DOMAIN_CODE = "delivery_unavailable";
export const DEVICE_ONLY_DOMAIN_CODE = "device_only";
export const NOT_FOUND_DOMAIN_CODE = "not_found";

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

export function isDaemonRpcError(error: unknown): error is DaemonRpcError {
  return error instanceof DaemonRpcError;
}
