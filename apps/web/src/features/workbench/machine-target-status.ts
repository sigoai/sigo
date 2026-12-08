import type { TerminalDirectory, TerminalMachine } from "@sigo/terminals/contract";
import { useState } from "react";

import { unreachableDurationLabel } from "./pane-status.ts";

// Single-point failure isolation and recovery detection for machine targets (SIGO-259):
// An individual `hc machine` target going offline or changing its permanent identity only affects that
// target's directory freshness and panes, never the local core or other healthy targets.

type CoreEntry = TerminalDirectory["cores"][number];

/** Whether this machine target is unavailable (unreachable, reconnecting, needs login, or identity mismatch). */
export function isMachineTargetOffline(machine: TerminalMachine | undefined): boolean {
  return Boolean(machine && machine.state !== "connected");
}

/** Whether this machine target is locked due to an identity mismatch at the same address/name. */
export function isMachineTargetIdentityMismatch(machine: TerminalMachine | undefined): boolean {
  return machine?.state === "identity_mismatch";
}

/** Whether this machine target's directory is waiting to sync (scoped to the machine target, not local core loss). */
export function isMachineTargetDirectoryStale(core: CoreEntry | undefined): boolean {
  if (!core?.machine) return false;
  return (
    core.machine.state !== "connected" || core.freshness === "stale" || core.freshness === "syncing"
  );
}

/** Scoped workspace banner text for a remote machine target. */
export function machineTargetBannerText(machine: TerminalMachine): string {
  if (machine.state === "identity_mismatch") {
    return `Remote machine ${machine.name}'s permanent identity changed. Connection stopped to avoid binding to a new core at the same address. This computer and other targets are unaffected.`;
  }
  if (machine.rawState === "needs_login" || machine.state === "needs_login") {
    return `Remote machine ${machine.name} needs to sign in again. This computer and other targets are unaffected.`;
  }
  if (machine.state === "connecting" || machine.state === "reconnecting") {
    return `Remote machine ${machine.name} is reconnecting. This computer and other targets are unaffected; your terminal will resume automatically once restored.`;
  }
  return `Remote machine ${machine.name} lost connection and is reconnecting. This computer and other targets are unaffected; the latest layout and terminal will resume automatically once restored.`;
}

/** Pane footer bar text for an unavailable remote machine target while keeping the last frame visible. */
export function machineTargetPaneBarText(
  machine: TerminalMachine,
  now: number = Date.now(),
): string {
  if (machine.state === "identity_mismatch") {
    return `${machine.name} identity changed · connection stopped; will not bind to a new core at the same address`;
  }
  if (machine.rawState === "needs_login" || machine.state === "needs_login") {
    return `${machine.name} needs to sign in again · this is the view from before it disconnected; this computer and other targets keep running`;
  }
  if (machine.state === "connecting" || machine.state === "reconnecting") {
    return `${machine.name} is reconnecting · this is the view from before it disconnected; this computer and other targets keep running`;
  }
  if (machine.since) {
    return `${machine.name} ${unreachableDurationLabel(machine.since, now)} · this is the view from before it went offline; this computer and other targets are unaffected`;
  }
  return `${machine.name} disconnected · this is the view from before it disconnected; this computer and other targets are unaffected`;
}

/** Failure scope for a single Machine target. Its viewers keep their last frame. */
export interface TargetLoss {
  readonly scope: "machine_target";
  readonly name: string;
  readonly state: string;
  readonly since: number | null;
  readonly message: string;
  readonly allowRetry: boolean;
  readonly retry: () => void;
}

export function machineTargetLoss(
  machine: TerminalMachine | undefined,
  now: number,
  retry: () => void,
): TargetLoss | undefined {
  if (!machine || !isMachineTargetOffline(machine)) return;
  return {
    scope: "machine_target",
    name: machine.name,
    state: machine.state,
    since: machine.since,
    message: machineTargetPaneBarText(machine, now),
    allowRetry: !isMachineTargetIdentityMismatch(machine),
    retry,
  };
}

export interface MachineRecoveryTrack {
  readonly coreId: string;
  readonly wasOffline: boolean;
  readonly lastGeneration: number | undefined;
  readonly recoveries: number;
}

export function createMachineRecoveryTrack(
  coreId: string,
  machine: TerminalMachine | undefined,
): MachineRecoveryTrack {
  return {
    coreId,
    wasOffline: isMachineTargetOffline(machine),
    lastGeneration: machine?.generation,
    recoveries: 0,
  };
}

/**
 * Advances the recovery counter for a single machine target:
 * - Increments only when the same machine target recovers from offline to `connected` (and not `identity_mismatch`),
 *   or when the server advances its independent generation.
 * - Identity changes (`identity_mismatch`) never increment the recovery counter, preventing auto-reattach to a new core at the same address.
 */
export function advanceMachineRecovery(
  previous: MachineRecoveryTrack,
  coreId: string,
  machine: TerminalMachine | undefined,
): MachineRecoveryTrack {
  if (previous.coreId !== coreId) {
    return createMachineRecoveryTrack(coreId, machine);
  }
  if (!machine) {
    if (
      !previous.wasOffline &&
      previous.lastGeneration === undefined &&
      previous.recoveries === 0
    ) {
      return previous;
    }
    return createMachineRecoveryTrack(coreId, undefined);
  }

  const offline = isMachineTargetOffline(machine);
  const nextGen = machine.generation;

  if (offline) {
    if (previous.wasOffline && previous.lastGeneration === nextGen) return previous;
    return {
      coreId,
      wasOffline: true,
      lastGeneration: nextGen,
      recoveries: previous.recoveries,
    };
  }

  const generationAdvanced =
    nextGen !== undefined &&
    previous.lastGeneration !== undefined &&
    nextGen > previous.lastGeneration;
  if (previous.wasOffline || generationAdvanced) {
    return {
      coreId,
      wasOffline: false,
      lastGeneration: nextGen,
      recoveries: previous.recoveries + 1,
    };
  }

  if (previous.lastGeneration === nextGen) return previous;
  return {
    coreId,
    wasOffline: false,
    lastGeneration: nextGen,
    recoveries: previous.recoveries,
  };
}

/** Tracks how many times a single machine target recovers from offline to online (with verified identity); does not affect this computer or other targets. */
export function useMachineTargetRecovery(
  coreId: string,
  machine: TerminalMachine | undefined,
): number {
  const [track, setTrack] = useState<MachineRecoveryTrack>(() =>
    createMachineRecoveryTrack(coreId, machine),
  );
  const next = advanceMachineRecovery(track, coreId, machine);
  if (next !== track) {
    setTrack(next);
    return next.recoveries;
  }
  return track.recoveries;
}
