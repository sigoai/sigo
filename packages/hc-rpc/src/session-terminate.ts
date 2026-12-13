// One-shot session teardown shared by every close path (session.ts).
import type { Socket } from "node:net";

import {
  CoreSessionError,
  type CoreSessionErrorCode,
  type CoreSessionErrorStage,
} from "./errors.ts";

export interface TerminateIo {
  readonly socket: Socket;
  isClosed(): boolean;
  markClosed(): void;
  failCalls(
    stage: CoreSessionErrorStage,
    code: CoreSessionErrorCode,
    message: string,
    cause?: unknown,
  ): void;
  closeChannels(error: CoreSessionError): void;
  closeAttachments(error: CoreSessionError): void;
  clearChannelState(): void;
  closeListeners(): void;
  resolveClosed(error: CoreSessionError): void;
}

/** Close the socket once, reject outstanding work, and notify close listeners. Idempotent. */
export function terminateSession(
  io: TerminateIo,
  stage: CoreSessionErrorStage,
  code: CoreSessionErrorCode,
  message: string,
  cause?: unknown,
): void {
  if (io.isClosed()) return;
  io.markClosed();
  io.socket.removeAllListeners();
  if (!io.socket.destroyed) io.socket.destroy();

  const sessionError = new CoreSessionError(stage, code, {
    message,
    ...(cause !== undefined && { cause }),
  });

  io.failCalls(stage, code, message, cause);
  io.closeChannels(sessionError);
  io.closeAttachments(sessionError);
  io.clearChannelState();
  io.closeListeners();
  io.resolveClosed(sessionError);
}
