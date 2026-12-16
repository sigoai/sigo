import {
  BOT_CONVERSATION_VERSION_MISMATCH_DOMAIN_CODE,
  BOT_NOT_FOUND_DOMAIN_CODE,
  BOT_PAUSED_DOMAIN_CODE,
  BOT_STOP_PENDING_DOMAIN_CODE,
  DECISION_NOT_FOUND_DOMAIN_CODE,
  DECRYPTION_FAILED_DOMAIN_CODE,
  HASH_MISMATCH_DOMAIN_CODE,
  INVALID_BUNDLE_DOMAIN_CODE,
  INVALID_REQUEST_DOMAIN_CODE,
  isDaemonRpcError,
  MODEL_NOT_READY_DOMAIN_CODE,
  RUNTIME_UNAVAILABLE_DOMAIN_CODE,
  StatusCode,
} from "@sigo/daemon-protocol";

import {
  BOT_API_PATHS,
  BOT_CONVERSATION_VERSION_MISMATCH,
  BOT_MODEL_NOT_READY_STATUS,
  botModelReadinessSchema,
} from "../contract.ts";
import { BotConversationError } from "./bot-conversation-protocol.ts";

/** Typed RPC error surfaced when a `BotsService` proto call returns a non-OK trailer. */
export class ProtoBotRpcError extends Error {
  override name = "ProtoBotRpcError";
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
    super(domainCode ? `${domainCode}: ${message}` : message);
    this.status = status;
    this.domainCode = domainCode;
    this.rpcMessage = message;
    this.details = { ...details };
  }
}

export interface ProtoBotHttpReply {
  readonly status: number;
  readonly body: unknown;
}

interface RpcErrorLike {
  readonly status: StatusCode;
  readonly domainCode: string;
  readonly rpcMessage: string;
  readonly details: Readonly<Record<string, string>>;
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

function extractStringMap(value: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  if (typeof value !== "object" || value === null) return result;
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") result[key] = entry;
  }
  return result;
}

/** Extract structured RPC error metadata even across ESM/tsdown module boundaries. */
export function asRpcErrorLike(error: unknown): RpcErrorLike | undefined {
  if (error instanceof ProtoBotRpcError || isDaemonRpcError(error)) {
    return error;
  }
  if (typeof error !== "object" || error === null) return undefined;
  const name = Reflect.get(error, "name");
  const status = Reflect.get(error, "status");
  const domainCode = Reflect.get(error, "domainCode");
  if (
    (name !== "DaemonRpcError" && name !== "ProtoBotRpcError") ||
    typeof status !== "number" ||
    typeof domainCode !== "string"
  ) {
    return undefined;
  }
  const rpcMessage = Reflect.get(error, "rpcMessage");
  const details = Reflect.get(error, "details");
  return {
    status: parseStatusCode(status),
    domainCode,
    rpcMessage: typeof rpcMessage === "string" ? rpcMessage : "",
    details: extractStringMap(details),
  };
}

/** Translate a `BotsService` RPC error into `BotConversationError` or `ProtoBotRpcError`. */
export function mapBotRpcError(path: string, error: unknown): never {
  const rpcErr = asRpcErrorLike(error);
  if (rpcErr) {
    if (path === BOT_API_PATHS.get || path === BOT_API_PATHS.stream) {
      if (
        rpcErr.domainCode === BOT_NOT_FOUND_DOMAIN_CODE ||
        rpcErr.status === StatusCode.NOT_FOUND
      ) {
        throw new BotConversationError("not_found", error);
      }
      if (
        rpcErr.domainCode === BOT_CONVERSATION_VERSION_MISMATCH_DOMAIN_CODE ||
        rpcErr.status === StatusCode.FAILED_PRECONDITION
      ) {
        throw new BotConversationError("unsupported_version", error);
      }
    }
    throw new ProtoBotRpcError(rpcErr.status, rpcErr.domainCode, rpcErr.rpcMessage, rpcErr.details);
  }
  throw error;
}

/** Map a `BotsService` RPC or conversation error to its canonical HTTP status and JSON body. */
export function mapProtoBotErrorToHttpReply(error: unknown): ProtoBotHttpReply {
  if (error instanceof BotConversationError) {
    if (error.kind === "not_found") {
      return { status: 404, body: { error: BOT_NOT_FOUND_DOMAIN_CODE } };
    }
    if (error.kind === "unsupported_version") {
      return { status: 409, body: { error: BOT_CONVERSATION_VERSION_MISMATCH } };
    }
    return { status: 502, body: { error: "invalid_response" } };
  }

  const rpcErr = asRpcErrorLike(error);
  if (!rpcErr) {
    return { status: 503, body: { error: RUNTIME_UNAVAILABLE_DOMAIN_CODE } };
  }

  if (rpcErr.domainCode === MODEL_NOT_READY_DOMAIN_CODE) {
    const readinessRaw = rpcErr.details["model_readiness"];
    let modelReadiness: unknown;
    if (readinessRaw) {
      try {
        modelReadiness = botModelReadinessSchema.parse(JSON.parse(readinessRaw));
      } catch {
        modelReadiness = undefined;
      }
    }
    return {
      status: BOT_MODEL_NOT_READY_STATUS,
      body: {
        error: MODEL_NOT_READY_DOMAIN_CODE,
        message: rpcErr.rpcMessage || "Model is not ready.",
        ...(modelReadiness !== undefined && { modelReadiness }),
      },
    };
  }
  if (
    rpcErr.domainCode === INVALID_REQUEST_DOMAIN_CODE ||
    rpcErr.domainCode === HASH_MISMATCH_DOMAIN_CODE ||
    rpcErr.domainCode === DECRYPTION_FAILED_DOMAIN_CODE ||
    rpcErr.domainCode === INVALID_BUNDLE_DOMAIN_CODE ||
    rpcErr.status === StatusCode.INVALID_ARGUMENT
  ) {
    return {
      status: 400,
      body: {
        error: rpcErr.domainCode || INVALID_REQUEST_DOMAIN_CODE,
        message: rpcErr.rpcMessage,
      },
    };
  }
  if (
    rpcErr.domainCode === BOT_NOT_FOUND_DOMAIN_CODE ||
    rpcErr.domainCode === DECISION_NOT_FOUND_DOMAIN_CODE ||
    rpcErr.status === StatusCode.NOT_FOUND
  ) {
    return { status: 404, body: { error: rpcErr.domainCode || BOT_NOT_FOUND_DOMAIN_CODE } };
  }
  if (
    rpcErr.domainCode === BOT_CONVERSATION_VERSION_MISMATCH_DOMAIN_CODE ||
    rpcErr.domainCode === BOT_PAUSED_DOMAIN_CODE ||
    rpcErr.domainCode === BOT_STOP_PENDING_DOMAIN_CODE ||
    rpcErr.status === StatusCode.FAILED_PRECONDITION
  ) {
    return {
      status: 409,
      body: {
        error: rpcErr.domainCode || BOT_CONVERSATION_VERSION_MISMATCH_DOMAIN_CODE,
        message: rpcErr.rpcMessage,
      },
    };
  }
  if (rpcErr.status === StatusCode.UNAUTHENTICATED) {
    return { status: 401, body: { error: rpcErr.domainCode || "session_required" } };
  }
  if (rpcErr.status === StatusCode.PERMISSION_DENIED) {
    return { status: 403, body: { error: rpcErr.domainCode || "permission_denied" } };
  }
  if (
    rpcErr.domainCode === RUNTIME_UNAVAILABLE_DOMAIN_CODE ||
    rpcErr.status === StatusCode.UNAVAILABLE
  ) {
    return { status: 503, body: { error: RUNTIME_UNAVAILABLE_DOMAIN_CODE } };
  }
  return {
    status: 500,
    body: { error: rpcErr.domainCode || "rpc_error", message: rpcErr.rpcMessage },
  };
}
