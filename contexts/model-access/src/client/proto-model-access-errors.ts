import {
  INVALID_REQUEST_DOMAIN_CODE,
  isDaemonRpcError,
  RUNTIME_UNAVAILABLE_DOMAIN_CODE,
  StatusCode,
} from "@sigo/daemon-protocol";
import { ZodError } from "zod";

import { ModelAccessRequestError } from "../client.ts";
import { normalizedModelErrorSchema, type NormalizedModelError } from "../contract.ts";

export interface ProtoModelAccessHttpReply {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

interface DaemonRpcErrorLike {
  readonly status: number;
  readonly domainCode: string;
  readonly rpcMessage: string;
  readonly details: Readonly<Record<string, string>>;
}

function parseNormalizedError(raw: string | undefined): NormalizedModelError | undefined {
  if (!raw) return undefined;
  try {
    const parsed = normalizedModelErrorSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    // Ignore malformed optional error details and fall back to status/domainCode mapping.
    return undefined;
  }
}

function mapStatusToHttp(status: number, domainCode: string, explicitStatus?: string): number {
  const parsed = explicitStatus ? Number(explicitStatus) : Number.NaN;
  if (Number.isInteger(parsed) && parsed >= 400 && parsed <= 599) return parsed;
  if (domainCode === "credential_not_found" || domainCode === "bot_not_found") return 404;
  if (domainCode === "credential_in_use") return 409;
  if (domainCode === "core_unavailable" || domainCode === "runtime_unavailable") return 503;
  if (status === StatusCode.NOT_FOUND) return 404;
  if (status === StatusCode.UNAVAILABLE) return 503;
  if (status === StatusCode.PERMISSION_DENIED) return 403;
  if (status === StatusCode.INVALID_ARGUMENT) return 400;
  if (status === StatusCode.FAILED_PRECONDITION) return 422;
  return 500;
}

function extractStringDetails(raw: object): Record<string, string> {
  const details: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string") details[key] = value;
  }
  return details;
}

function asDaemonRpcError(error: unknown): DaemonRpcErrorLike | undefined {
  if (isDaemonRpcError(error)) return error;
  if (
    error instanceof Error &&
    "status" in error &&
    typeof error.status === "number" &&
    "domainCode" in error &&
    typeof error.domainCode === "string" &&
    "rpcMessage" in error &&
    typeof error.rpcMessage === "string" &&
    "details" in error &&
    typeof error.details === "object" &&
    error.details !== null
  ) {
    return {
      status: error.status,
      domainCode: error.domainCode,
      rpcMessage: error.rpcMessage,
      details: extractStringDetails(error.details),
    };
  }
  return undefined;
}

export function mapProtoModelAccessRpcError(error: unknown): never {
  const rpcError = asDaemonRpcError(error);
  if (rpcError) {
    const normalizedError = parseNormalizedError(rpcError.details.normalized_error);
    const httpStatus = mapStatusToHttp(
      rpcError.status,
      rpcError.domainCode,
      rpcError.details.http_status,
    );
    const code = normalizedError?.code ?? (rpcError.domainCode || "model_request_failed");
    const message = normalizedError?.message ?? (rpcError.rpcMessage || code);
    throw new ModelAccessRequestError(code, message, httpStatus, normalizedError);
  }
  throw error;
}

export function mapProtoModelAccessErrorToHttpReply(error: unknown): ProtoModelAccessHttpReply {
  if (error instanceof ZodError) {
    return { status: 400, body: { error: INVALID_REQUEST_DOMAIN_CODE } };
  }
  if (error instanceof ModelAccessRequestError) {
    return {
      status: error.status,
      body: {
        error: error.code,
        message: error.message,
        ...(error.normalizedError !== undefined && { normalizedError: error.normalizedError }),
      },
    };
  }
  const rpcError = asDaemonRpcError(error);
  if (rpcError) {
    const normalizedError = parseNormalizedError(rpcError.details.normalized_error);
    const status = mapStatusToHttp(
      rpcError.status,
      rpcError.domainCode,
      rpcError.details.http_status,
    );
    const code = normalizedError?.code ?? (rpcError.domainCode || "model_request_failed");
    const message = normalizedError?.message ?? (rpcError.rpcMessage || code);
    return {
      status,
      body: {
        error: code,
        message,
        ...(normalizedError !== undefined && { normalizedError }),
      },
    };
  }
  return { status: 503, body: { error: RUNTIME_UNAVAILABLE_DOMAIN_CODE } };
}
