import type { CloudEnvironmentState } from "@sigo/cloud-environments/contract";
import type { TerminalDirectory } from "@sigo/terminals/contract";

import { useCloudUsage } from "../cloud/cloud-api.ts";

// Account computer list types and current-computer summary shared by Settings (Models).

export type ComputerStatus =
  /** Directory is readable. */
  | "online"
  /** Relay reports offline or read failed; previously read state remains listed. */
  | "offline"
  /** That computer enabled "New devices require approval" and is waiting to approve this device. */
  | "approval"
  /** That computer denied or revoked this device, or is no longer in the account. */
  | "refused";

export interface Computer {
  environmentId: string;
  name: string;
  /** Local computer on desktop; the currently opened computer on Web. */
  local: boolean;
  /** Currently shown in the main area. */
  current: boolean;
  status: ComputerStatus;
  /** Verification code computed by this device while waiting for that computer's approval (verified on that computer). */
  approvalCode: string | undefined;
  /** Most recently read directory; undefined if never read. */
  directory: TerminalDirectory | undefined;
  /** Last time the account's computer list saw it online (remote computers only); null if never. */
  lastSeenAt?: Date | null | undefined;
  /** True when this environment is a managed Sigo Cloud environment. */
  isCloud?: boolean | undefined;
  /** Managed Cloud environment runtime state (`running`, `hibernated`, `waking`). */
  cloudState?: CloudEnvironmentState | undefined;
  /** True when daily cloud quota is 100% exhausted (viewing stays unlocked; continued work paused). */
  quotaExhausted?: boolean | undefined;
}

/** Failed to read another computer's directory: access failure reason, plus verification code when waiting for approval. */
export class ComputerUnavailable extends Error {
  override name = "ComputerUnavailable";
  readonly reason: string;
  readonly code: string | undefined;
  constructor(reason: string, code?: string) {
    super(`Computer unavailable: ${reason}.`);
    this.reason = reason;
    this.code = code;
  }
}

const REFUSALS = new Set(["not_in_account", "grant_rejected", "device_revoked", "approval_denied"]);

/** Map access failure reason to group header status. */
export function computerStatus(
  error: unknown,
  listedOnline: boolean,
  loaded: boolean,
): ComputerStatus {
  if (error instanceof ComputerUnavailable) {
    if (error.reason === "approval_pending") return "approval";
    if (REFUSALS.has(error.reason)) return "refused";
    return "offline";
  }
  if (error) return "offline";
  return loaded || listedOnline ? "online" : "offline";
}

/**
 * Computer list for the active environment context.
 */
export function useComputers(
  current: TerminalDirectory | undefined,
  currentError = false,
): {
  computers: Computer[];
  /** Signed into an account. */
  signedIn: boolean;
  /** The account's computer list has loaded (or there is none to load), so a computer missing from it is really gone. */
  settled: boolean;
} {
  const cloudUsage = useCloudUsage();
  const cloudById = new Map(
    (cloudUsage.data?.environments ?? []).map((env) => [env.environmentId, env]),
  );
  const currentCloud = current ? cloudById.get(current.environmentId) : undefined;
  return {
    signedIn: cloudUsage.signedIn,
    settled: true,
    computers: current
      ? [
          {
            environmentId: current.environmentId,
            name: current.name || "This computer",
            local: true,
            current: true,
            status: currentError ? "offline" : "online",
            approvalCode: undefined,
            directory: current,
            ...(currentCloud && {
              isCloud: true,
              cloudState: currentCloud.state,
              quotaExhausted: Boolean(cloudUsage.data?.exhausted),
            }),
          },
        ]
      : [],
  };
}

/** Computers remaining after filtering; returns all computers if the filtered one is no longer listed. */
export function visibleComputers(computers: readonly Computer[], filter: string): Computer[] {
  const chosen = computers.filter(({ environmentId }) => environmentId === filter);
  return chosen.length ? chosen : [...computers];
}
