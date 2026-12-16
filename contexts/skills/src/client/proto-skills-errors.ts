import {
  CHECKOUT_SKILL_READ_ONLY_DOMAIN_CODE,
  INVALID_REQUEST_DOMAIN_CODE,
  INVALID_SKILL_DOMAIN_CODE,
  isDaemonRpcError,
  OFFICIAL_SKILL_READ_ONLY_DOMAIN_CODE,
  RUNTIME_UNAVAILABLE_DOMAIN_CODE,
  SKILL_NOT_FOUND_DOMAIN_CODE,
  SLUG_CONFLICT_DOMAIN_CODE,
  StatusCode,
} from "@sigo/daemon-protocol";

/** Typed RPC error surfaced when a `SkillsService` proto call returns a non-OK trailer. */
export class ProtoSkillRpcError extends Error {
  override name = "ProtoSkillRpcError";
  readonly status: StatusCode;
  readonly domainCode: string;
  readonly rpcMessage: string;

  constructor(status: StatusCode, domainCode: string, message: string) {
    super(domainCode ? `${domainCode}: ${message}` : message);
    this.status = status;
    this.domainCode = domainCode;
    this.rpcMessage = message;
  }
}

export interface ProtoSkillHttpReply {
  readonly status: number;
  readonly body: unknown;
}

interface SkillRpcErrorLike {
  readonly status: StatusCode;
  readonly domainCode: string;
  readonly rpcMessage: string;
}

function parseStatusCode(code: number): StatusCode {
  switch (code) {
    case StatusCode.UNSPECIFIED:
      return StatusCode.UNSPECIFIED;
    case StatusCode.OK:
      return StatusCode.OK;
    case StatusCode.CANCELLED:
      return StatusCode.CANCELLED;
    case StatusCode.INVALID_ARGUMENT:
      return StatusCode.INVALID_ARGUMENT;
    case StatusCode.DEADLINE_EXCEEDED:
      return StatusCode.DEADLINE_EXCEEDED;
    case StatusCode.NOT_FOUND:
      return StatusCode.NOT_FOUND;
    case StatusCode.ALREADY_EXISTS:
      return StatusCode.ALREADY_EXISTS;
    case StatusCode.PERMISSION_DENIED:
      return StatusCode.PERMISSION_DENIED;
    case StatusCode.UNAUTHENTICATED:
      return StatusCode.UNAUTHENTICATED;
    case StatusCode.FAILED_PRECONDITION:
      return StatusCode.FAILED_PRECONDITION;
    case StatusCode.CONFLICT:
      return StatusCode.CONFLICT;
    case StatusCode.UNIMPLEMENTED:
      return StatusCode.UNIMPLEMENTED;
    case StatusCode.INTERNAL:
      return StatusCode.INTERNAL;
    case StatusCode.UNAVAILABLE:
      return StatusCode.UNAVAILABLE;
    default:
      return StatusCode.UNSPECIFIED;
  }
}

/** Extract structured RPC error metadata even across ESM/tsdown module boundaries. */
function asSkillRpcErrorLike(error: unknown): SkillRpcErrorLike | undefined {
  if (error instanceof ProtoSkillRpcError || isDaemonRpcError(error)) {
    return error;
  }
  if (typeof error !== "object" || error === null) return undefined;
  const name = Reflect.get(error, "name");
  const status = Reflect.get(error, "status");
  const domainCode = Reflect.get(error, "domainCode");
  if (
    (name !== "DaemonRpcError" && name !== "ProtoSkillRpcError") ||
    typeof status !== "number" ||
    typeof domainCode !== "string"
  ) {
    return undefined;
  }
  const rpcMessage = Reflect.get(error, "rpcMessage");
  return {
    status: parseStatusCode(status),
    domainCode,
    rpcMessage: typeof rpcMessage === "string" ? rpcMessage : "",
  };
}

export function mapSkillRpcError(error: unknown): never {
  const rpcErr = asSkillRpcErrorLike(error);
  if (rpcErr) {
    throw new ProtoSkillRpcError(rpcErr.status, rpcErr.domainCode, rpcErr.rpcMessage);
  }
  throw error;
}

/** Map a `ProtoSkillRpcError` or `DaemonRpcError` onto the HTTP status/error body expected by Skills clients. */
export function mapProtoSkillErrorToHttpReply(error: unknown): ProtoSkillHttpReply {
  const rpcErr = asSkillRpcErrorLike(error);
  if (!rpcErr) {
    return { status: 500, body: { error: "internal_error" } };
  }
  const code = rpcErr.domainCode;
  if (code === SKILL_NOT_FOUND_DOMAIN_CODE || rpcErr.status === StatusCode.NOT_FOUND) {
    return { status: 404, body: { error: SKILL_NOT_FOUND_DOMAIN_CODE } };
  }
  if (
    code === OFFICIAL_SKILL_READ_ONLY_DOMAIN_CODE ||
    code === CHECKOUT_SKILL_READ_ONLY_DOMAIN_CODE ||
    code === SLUG_CONFLICT_DOMAIN_CODE
  ) {
    return { status: 409, body: { error: code } };
  }
  if (code === INVALID_SKILL_DOMAIN_CODE || code === INVALID_REQUEST_DOMAIN_CODE) {
    return { status: 400, body: { error: code } };
  }
  if (code === RUNTIME_UNAVAILABLE_DOMAIN_CODE || rpcErr.status === StatusCode.UNAVAILABLE) {
    return { status: 503, body: { error: RUNTIME_UNAVAILABLE_DOMAIN_CODE } };
  }
  if (rpcErr.status === StatusCode.INVALID_ARGUMENT) {
    return { status: 400, body: { error: code || INVALID_REQUEST_DOMAIN_CODE } };
  }
  if (rpcErr.status === StatusCode.PERMISSION_DENIED) {
    return { status: 403, body: { error: code || "permission_denied" } };
  }
  if (rpcErr.status === StatusCode.UNAUTHENTICATED) {
    return { status: 401, body: { error: code || "session_required" } };
  }
  return { status: 500, body: { error: code || "internal_error" } };
}
