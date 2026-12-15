import { StatusCode, type Trailer } from "./gen/index.ts";

export const UPDATE_CLIENT_DOMAIN_CODE = "update_client";
export const UPDATE_DAEMON_DOMAIN_CODE = "update_daemon";
export const APPROVAL_REQUIRED_DOMAIN_CODE = "approval_required";
export const RUNTIME_UNAVAILABLE_DOMAIN_CODE = "runtime_unavailable";
export const BOT_NOT_FOUND_DOMAIN_CODE = "bot_not_found";
export const BOT_CONVERSATION_VERSION_MISMATCH_DOMAIN_CODE = "bot_conversation_version_mismatch";
export const INVALID_REQUEST_DOMAIN_CODE = "invalid_request";
export const INVALID_SCHEDULE_DOMAIN_CODE = "invalid_schedule";
export const OWNER_ONLY_DOMAIN_CODE = "owner_only";
export const PROPOSAL_NOT_FOUND_DOMAIN_CODE = "proposal_not_found";
export const ROUTINE_NOT_FOUND_DOMAIN_CODE = "routine_not_found";
export const VERSION_CONFLICT_DOMAIN_CODE = "version_conflict";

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
