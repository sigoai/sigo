import {
  normalizeMachineTargetState,
  type ClientTransportScope,
  type EnvironmentProjectionState,
  type LocalCoreStatus,
  type MachineTargetConnectionState,
  type MachineTargetStatus,
} from "@sigo/environment/contract";
import { machineStatusText } from "@sigo/layout/client";

import type { MobileEnvironmentProjectionState } from "./environment-projection.ts";

// Mobile four-scope failure classification (SIGO-263):
// 1. Environment transport lost (relay disconnected / Companion offline / network down)
// 2. Local core unreachable (from Companion projection's localCoreStatus)
// 3. Machine target offline / identity mismatch (affects only that target and its panes; local and other targets stay usable)
// 4. Single-pane terminal stream interrupted (affects only that pane; other panes and directory stay usable)
// When the directory is stale or syncing, keep the previous directory and let open terminals remain observable and interactive.

export type ComputerBannerScope = "transport" | "local_core" | "directory_stale";

export interface ComputerConnectionBanner {
  readonly scope: ComputerBannerScope;
  readonly title: string;
  readonly detail: string;
  readonly tone: "neutral" | "warning";
}

export interface SpaceMachineIssue {
  readonly id: string;
  readonly name: string;
  readonly state: Exclude<MachineTargetConnectionState, "connected">;
  readonly title: string;
  readonly detail: string;
}

export type TerminalFailureScope = "transport" | "local_core" | "machine_target" | "pane";

export type TerminalPaneStatus =
  | "connecting"
  | "reconnecting"
  | "observing"
  | "disconnected"
  | "unavailable"
  | "failed";

export interface TerminalConnectionIssue {
  readonly scope: TerminalFailureScope;
  readonly kind: "disconnected" | "failed" | "unavailable";
  /** Whether to block input on the current pane and dim its last frame. */
  readonly blocking: boolean;
  /** Machine target name (only set for machine_target scope). */
  readonly targetName?: string;
  /** Permanent machine target identity mismatch: never auto-reconnect to a different core at the same address. */
  readonly identityMismatch?: boolean;
  /** Local core unreachable (distinct from actively auto-reconnecting). */
  readonly coreUnreachable?: boolean;
}

/** Looks up the machine target status for a given coreId in the environment projection; returns undefined for local core. */
export function findMachineForCore(
  projection: EnvironmentProjectionState | undefined,
  coreId: string,
): MachineTargetStatus | undefined {
  if (!projection) return undefined;
  const direct = projection.machines.find((machine) => machine.id === coreId);
  if (direct) return direct;

  const core = projection.directory.cores.find((item) => item.coreId === coreId);
  if (!core?.machine) return undefined;
  const byMachineId = projection.machines.find((machine) => machine.id === core.machine?.id);
  if (byMachineId) return byMachineId;

  return {
    id: core.machine.id,
    name: core.machine.name,
    sourceCoreId: projection.directory.cores.find((item) => !item.machine)?.coreId ?? core.coreId,
    state: normalizeMachineTargetState(core.machine.state),
    ...(core.machine.rawState !== undefined && { rawState: core.machine.rawState }),
    freshness: core.freshness ?? "fresh",
    since: core.machine.since,
    why: core.machine.why,
    host: core.machine.host,
    version: core.machine.version,
    ...(core.machine.generation !== undefined && { generation: core.machine.generation }),
    ...(core.machine.lastSyncedAt !== undefined && { lastSyncedAt: core.machine.lastSyncedAt }),
    ...(core.machine.expectedId !== undefined && { expectedId: core.machine.expectedId }),
    ...(core.machine.actualId !== undefined && { actualId: core.machine.actualId }),
  };
}

/**
 * Workbench / Spaces list-level status banner:
 * - Environment transport lost -> show reconnecting notice and keep the last Spaces and terminal list;
 * - Local core unreachable -> show local core lost/reconnecting notice and keep the last directory;
 * - Directory syncing (freshness is stale/syncing while core is online) -> lightweight sync notice without marking offline;
 * - Single machine target offline does not escalate to a computer-wide banner here; it appears on that target's row and Space detail.
 */
export function resolveComputerBanner(
  state: Pick<MobileEnvironmentProjectionState, "phase" | "transport" | "projection"> & {
    readonly coreUnavailable?: boolean;
  },
): ComputerConnectionBanner | undefined {
  if (state.coreUnavailable) {
    return {
      scope: "local_core",
      title: "Local core lost, reconnecting",
      detail:
        "Companion is reconnecting to the local core. The directory and terminals will sync automatically once restored.",
      tone: "warning",
    };
  }
  if (state.phase !== "ready" || !state.projection) return undefined;

  if (state.transport === "reconnecting" || state.transport === "relay_disconnected") {
    return {
      scope: "transport",
      title: "Connection lost, reconnecting",
      detail:
        "Showing the last loaded Projects and terminals. They will sync automatically once reconnected.",
      tone: "warning",
    };
  }

  const { localCore } = state.projection;
  if (localCore.state === "reconnecting" || localCore.state === "unreachable") {
    return {
      scope: "local_core",
      title:
        localCore.state === "unreachable"
          ? "Local core unreachable"
          : "Local core lost, reconnecting",
      detail:
        "Companion is reconnecting to the local core. The directory and terminals will sync automatically once restored.",
      tone: "warning",
    };
  }

  if (localCore.freshness === "stale" || localCore.freshness === "syncing") {
    return {
      scope: "directory_stale",
      title: "Syncing directory",
      detail: "Showing the last loaded list. Open terminals can still be viewed and used.",
      tone: "neutral",
    };
  }

  return undefined;
}

/** Remote machine failure notice shown in Space detail; returns undefined for local core or online remote machines. */
export function resolveSpaceMachineIssue(
  projection: EnvironmentProjectionState | undefined,
  coreId: string,
  now: number = Date.now(),
): SpaceMachineIssue | undefined {
  const machine = findMachineForCore(projection, coreId);
  if (!machine || machine.state === "connected") return undefined;

  if (machine.state === "identity_mismatch") {
    return {
      id: machine.id,
      name: machine.name,
      state: "identity_mismatch",
      title: `${machine.name} · Identity changed`,
      detail:
        "This remote machine's core identity changed from before. It has been isolated without affecting this computer or other remote machines.",
    };
  }

  const statusText = machineStatusText(machine, now);
  return {
    id: machine.id,
    name: machine.name,
    state: machine.state,
    title: `${machine.name} · ${statusText}`,
    detail:
      machine.state === "reconnecting"
        ? "Reconnecting to this remote machine. This computer and other remote machines are unaffected."
        : "This remote machine is temporarily unreachable. This computer and other remote machines are unaffected, and it will update automatically once restored.",
  };
}

/**
 * Four-scope failure classification for the terminal observation screen:
 * - Recognize 404 first (the terminal itself was closed/removed);
 * - If belonging to a failing machine target, isolate and pause only that target's panes;
 * - If the local core is unreachable, classify as local_core;
 * - If the pane stream disconnected or failed, distinguish `transport` (environment transport down) vs `pane` (single pane down);
 * - Return undefined when only the directory is stale/syncing or the projection stream is briefly reconnecting while the terminal stream stays alive.
 */
export function resolveTerminalConnectionIssue({
  transport,
  localCore,
  machine,
  paneStatus,
}: {
  transport: ClientTransportScope | undefined;
  localCore: LocalCoreStatus | undefined;
  machine: MachineTargetStatus | undefined;
  paneStatus: TerminalPaneStatus;
}): TerminalConnectionIssue | undefined {
  if (paneStatus === "unavailable") {
    return { scope: "pane", kind: "unavailable", blocking: true };
  }

  if (machine && machine.state !== "connected") {
    const identityMismatch = machine.state === "identity_mismatch";
    return {
      scope: "machine_target",
      kind: paneStatus === "failed" ? "failed" : "disconnected",
      blocking: true,
      targetName: machine.name,
      ...(identityMismatch && { identityMismatch: true }),
    };
  }

  if (localCore && (localCore.state === "reconnecting" || localCore.state === "unreachable")) {
    return {
      scope: "local_core",
      kind: paneStatus === "failed" ? "failed" : "disconnected",
      blocking: true,
      ...(localCore.state === "unreachable" && { coreUnreachable: true }),
    };
  }

  if (paneStatus === "disconnected" || paneStatus === "failed") {
    if (transport === "reconnecting" || transport === "relay_disconnected") {
      return {
        scope: "transport",
        kind: paneStatus,
        blocking: true,
      };
    }
    return {
      scope: "pane",
      kind: paneStatus,
      blocking: true,
    };
  }

  return undefined;
}
