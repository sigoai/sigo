import type { TerminalDirectory } from "@sigo/terminals/contract";

import { listTerminals, readApprovalStatus } from "../environment-api.ts";
import { EnvironmentError, type EnvironmentConnection } from "./connection.ts";
import {
  AccessRefused,
  ApprovalPending,
  type AccessRefusal,
  type WaitingApproval,
} from "./join.ts";

// Open a computer under the account: Trusted devices list terminals directly; if the computer requires approval for new devices, stop on the waiting screen (IOSStateApproval)
// and poll `/api/approval` with the token issued by grant: once approved, the same token opens directly; if expired, request a new code; if denied, stop.

export type ComputerRefusal = AccessRefusal | "approval_denied";

export type ComputerAccess =
  | { kind: "ready"; directory: TerminalDirectory }
  | { kind: "waiting"; waiting: WaitingApproval }
  | { kind: "refused"; reason: ComputerRefusal };

async function list(
  connection: EnvironmentConnection,
  signal: AbortSignal,
): Promise<ComputerAccess> {
  try {
    return { kind: "ready", directory: await listTerminals(connection, signal) };
  } catch (error) {
    if (error instanceof ApprovalPending) return { kind: "waiting", waiting: error.waiting };
    if (error instanceof AccessRefused) return { kind: "refused", reason: error.reason };
    throw error;
  }
}

/** Pending approval token was lost (connection cache cleared): return undefined so the caller can re-request. */
async function readStatus(connection: EnvironmentConnection, signal: AbortSignal) {
  try {
    return await readApprovalStatus(connection, signal);
  } catch (error) {
    if (error instanceof EnvironmentError && error.status === 401) return undefined;
    throw error;
  }
}

/** `waiting` is the previously shown pending state; when present, check approval status first without re-requesting (re-requesting rotates the code). */
export async function openComputer(
  connection: EnvironmentConnection,
  signal: AbortSignal,
  waiting?: WaitingApproval,
): Promise<ComputerAccess> {
  const status = waiting && (await readStatus(connection, signal));
  if (waiting && status) {
    if (status.state === "pending")
      return { kind: "waiting", waiting: { ...waiting, expiresAt: status.expiresAt } };
    if (status.state === "denied") return { kind: "refused", reason: "approval_denied" };
    // approved: the same token is now an AccessSession; expired: fall through to re-join for a new code.
  }
  return list(connection, signal);
}
