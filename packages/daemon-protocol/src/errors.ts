import { StatusCode, type Trailer } from "./gen/index.ts";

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
