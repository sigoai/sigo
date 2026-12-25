import { DOMAIN_CODES, isDaemonRpcError, StatusCode } from "@sigo/daemon-protocol";
import type { DaemonRpcClient } from "@sigo/daemon-protocol";

import { listTrustedDevices, revokeTrustedDevice } from "./device-access.ts";

// Signing out ends this device's trust on every computer it can reach (ADR-0098). A computer that
// cannot be reached never holds up the sign-out: its name is reported instead, and deleting the
// device key makes the trust it still records unusable.

/** Longest wait for all computers together; they are asked at the same time. */
export const END_TRUST_DEADLINE_MS = 8_000;

/** End this device's own trust on the computer behind `rpc`. Already having none also counts. */
export async function endDeviceTrust(rpc: DaemonRpcClient, signal: AbortSignal): Promise<void> {
  try {
    const { currentDeviceId } = await listTrustedDevices(rpc, signal);
    await revokeTrustedDevice(rpc, currentDeviceId, signal);
  } catch (error) {
    if (
      isDaemonRpcError(error) &&
      (error.status === StatusCode.UNAUTHENTICATED ||
        error.domainCode === DOMAIN_CODES.DEVICE_REVOKED)
    )
      return;
    throw error;
  }
}

export interface SignOutComputer {
  readonly id: string;
  readonly name: string;
  readonly online: boolean;
}

/** Runs `endTrust` for every online computer and returns the names of those that still trust this device. */
export async function endTrustOnComputers(
  computers: readonly SignOutComputer[],
  endTrust: (environmentId: string, signal: AbortSignal) => Promise<void>,
  deadlineMs: number = END_TRUST_DEADLINE_MS,
): Promise<string[]> {
  const deadline = AbortSignal.timeout(deadlineMs);
  const expired = new Promise<never>((_resolve, reject) => {
    deadline.addEventListener("abort", () => reject(deadline.reason), { once: true });
  });
  // Nothing may be waiting when the deadline passes.
  expired.catch(() => undefined);
  const results = await Promise.allSettled(
    computers.map(({ id, online }) =>
      online
        ? // A connection attempt that ignores its signal must not hold up the sign-out either.
          Promise.race([endTrust(id, deadline), expired])
        : Promise.reject(new Error("The computer is offline.")),
    ),
  );
  return computers.flatMap(({ name }, index) =>
    results[index]?.status === "fulfilled" ? [] : [name],
  );
}
