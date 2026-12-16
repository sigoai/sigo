import type { CloudEnvironmentState } from "@sigo/cloud-environments/contract";
import { useShallow } from "@sigo/state/react";
import type { InboxEntry, TerminalDirectory, TerminalInbox } from "@sigo/terminals/contract";

import {
  useBrowserAccountEnvironments,
  useBrowserAccountSession,
} from "../account/account-session.ts";
import { useCloudUsage } from "../cloud/cloud-api.ts";
import { useDesktopAccount, useDesktopEnvironments } from "../desktop/use-desktop.ts";
import { computerClient } from "../environment/environment-api.ts";
import {
  useEnvironmentTopologies,
  useEnvironmentTopology,
  type EnvironmentProjectionStoreState,
} from "../environment/environment-projection.ts";
import type { InboxState } from "../inbox/inbox-api.ts";
import { useWebAccessState } from "../security/access-scopes.ts";
import { useWorkbench } from "./workbench-context.ts";

// Sidebar aggregation by computer (roadmap "Computers & core", SIGO-112 / SIGO-262): once signed in, desktop and local browser list all computers under the account.
// Local and other account computers share the `/api/environment/stream` projection stream (sharing the same module-level store as the main area, replacing periodic
// `/api/terminals` polling). Hosted Web opens one computer per page, so that is the single computer listed.

export type ComputerStatus =
  /** Directory is readable. */
  | "online"
  /** Relay reports offline or read failed; previously read Spaces and Inbox entries remain listed. */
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

function projectionComputerStatus(
  stream: EnvironmentProjectionStoreState | undefined,
  listedOnline: boolean,
): ComputerStatus {
  if (!stream) return listedOnline ? "online" : "offline";
  if (stream.status === "approval") return "approval";
  if (stream.status === "refused" || stream.status === "disconnected") return "refused";
  if (
    stream.status === "error" ||
    stream.streamDisconnected ||
    stream.coreUnavailable ||
    stream.projection?.localCore.state === "unreachable" ||
    stream.projection?.localCore.state === "reconnecting"
  ) {
    return "offline";
  }
  return stream.projection || listedOnline ? "online" : "offline";
}

/**
 * Computers under the account's "My computers" when local browser is signed into the selected service (SIGO-163). Hosted Web and desktop skip this (`service` is
 * undefined): hosted Web shows one computer per page, and desktop's account session lives in the main process via IPC. Shares session and list cache with the account page.
 */
function useBrowserAccountComputers(service: URL | undefined) {
  const session = useBrowserAccountSession(service);
  const signedIn = Boolean(service && session.data);
  const environments = useBrowserAccountEnvironments(signedIn ? service : undefined);
  return {
    signedIn,
    listed: signedIn ? (environments.data?.environments ?? []) : [],
    settled: !service || (session.isSuccess && (!signedIn || environments.isSuccess)),
  };
}

/**
 * Sidebar computer list: local computer (or current Web computer) first, followed by the rest in "My computers" order.
 * `current` is the directory of the computer currently displayed in the main area.
 */
export function useComputers(
  current: TerminalDirectory | undefined,
  currentError = false,
): {
  computers: Computer[];
  /** Signed into an account: show the "All computers" filter. */
  signedIn: boolean;
  /** The account's computer list has loaded (or there is none to load), so a computer missing from it is really gone. */
  settled: boolean;
} {
  const workbench = useWorkbench();
  const { host, local: currentIsLocal, environmentId, localEnvironmentId } = workbench;
  const localBrowser = !host && localEnvironmentId !== undefined;
  const browser = useBrowserAccountComputers(localBrowser ? workbench.service : undefined);
  const desktopAccount = useDesktopAccount();
  const desktopSignedIn = desktopAccount.data?.kind === "signed_in";
  const desktopEnvironments = useDesktopEnvironments(desktopSignedIn);
  const desktopListed = desktopEnvironments.data?.environments ?? [];
  const cloudUsage = useCloudUsage();
  const cloudById = new Map(
    (cloudUsage.data?.environments ?? []).map((env) => [env.environmentId, env]),
  );
  const signedIn = host ? desktopSignedIn : browser.signedIn;
  const remoteInMain = (host || localBrowser) && !currentIsLocal ? environmentId : undefined;
  const baseRemotes = !signedIn
    ? []
    : host
      ? desktopListed.filter(({ self, id }) => !self && id !== localEnvironmentId)
      : browser.listed.filter(({ id }) => id !== localEnvironmentId);
  const baseRemoteIds = new Set(baseRemotes.map(({ id }) => id));
  const extraCloudRemotes = signedIn
    ? (cloudUsage.data?.environments ?? [])
        .filter(
          (env) =>
            env.environmentId !== localEnvironmentId && !baseRemoteIds.has(env.environmentId),
        )
        .map((env) => ({
          id: env.environmentId,
          name: env.name,
          online: env.state === "running" && !cloudUsage.data?.exhausted,
          lastSeenAt: null,
        }))
    : [];
  const remotes = [...baseRemotes, ...extraCloudRemotes];

  const localClient =
    localEnvironmentId !== undefined ? computerClient(workbench, localEnvironmentId) : undefined;
  const subscribeLocalSidebar = Boolean(remoteInMain && localClient);
  const localProjection = useEnvironmentTopology(
    localClient ?? workbench.client,
    host,
    subscribeLocalSidebar,
  );

  // All remote computers share the `/api/environment/stream` store with the main area with zero periodic `/api/terminals` polling.
  // Never open live projection streams to Hibernated or quota-exhausted Cloud environments (zero container wakes!).
  const selectRemoteClients = useShallow(() =>
    remotes.map(({ id }) => computerClient(workbench, id)),
  );
  const readRemoteClients = () => selectRemoteClients(undefined);
  const remoteClients = useWebAccessState(readRemoteClients);
  const remoteStreams = useEnvironmentTopologies(
    remoteClients.map((client) => {
      const id = client.target.environmentId;
      const cloudEnv = cloudById.get(id);
      const avoidWake =
        cloudEnv !== undefined &&
        (cloudEnv.state !== "running" || Boolean(cloudUsage.data?.exhausted));
      return { client, host, enabled: !avoidWake && (host || id !== remoteInMain) };
    }),
  );

  // Hosted Web: list only the computer in the main area on this page (plus cloud metadata if applicable).
  if (!host && !localBrowser) {
    const currentCloud = current ? cloudById.get(current.environmentId) : undefined;
    return {
      signedIn: false,
      // One computer per page is not the account's list: never treat other computers as gone.
      settled: false,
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

  const localDirectory = remoteInMain ? localProjection.projection?.directory : current;
  const localSidebarError =
    localProjection.status === "error" ||
    localProjection.streamDisconnected ||
    localProjection.coreUnavailable ||
    localProjection.projection?.localCore.state === "unreachable" ||
    localProjection.projection?.localCore.state === "reconnecting";
  const self = desktopListed.find(({ self }) => self);
  const computers: Computer[] = [];
  if (host || localDirectory || !remoteInMain)
    computers.push({
      environmentId: localDirectory?.environmentId ?? localEnvironmentId ?? self?.id ?? "",
      name: localDirectory?.name || "This computer",
      local: true,
      current: !remoteInMain,
      status: (remoteInMain ? localSidebarError : currentError) ? "offline" : "online",
      approvalCode: undefined,
      directory: localDirectory,
    });
  remotes.forEach(({ id, name, online, lastSeenAt }, index) => {
    const stream = remoteStreams[index];
    const inMain = id === remoteInMain;
    const cloudEnv = cloudById.get(id);
    const cloudExhausted = Boolean(cloudEnv && cloudUsage.data?.exhausted);
    const directory =
      stream?.projection?.directory ??
      (inMain && current?.environmentId === id ? current : undefined);
    const resolvedStatus: ComputerStatus = cloudEnv
      ? cloudExhausted || cloudEnv.state !== "running"
        ? "offline"
        : inMain && currentError
          ? "offline"
          : projectionComputerStatus(stream, online)
      : inMain && currentError
        ? "offline"
        : inMain && !host && current
          ? "online"
          : projectionComputerStatus(stream, online);
    computers.push({
      environmentId: id,
      name: cloudEnv?.name ?? name,
      local: false,
      current: inMain,
      status: resolvedStatus,
      approvalCode: stream?.approval?.waiting.code,
      directory,
      lastSeenAt,
      ...(cloudEnv && {
        isCloud: true,
        cloudState: cloudEnv.state,
        quotaExhausted: cloudExhausted,
      }),
    });
  });
  const settled = host
    ? desktopAccount.isSuccess && (!desktopSignedIn || desktopEnvironments.isSuccess)
    : browser.settled;
  return { signedIn, settled, computers };
}

export { useComputerFilter } from "./computer-filter-preference.ts";

/** Computers remaining after filtering; returns all computers if the filtered one is no longer listed (signed out or unlinked). */
export function visibleComputers(computers: readonly Computer[], filter: string): Computer[] {
  const chosen = computers.filter(({ environmentId }) => environmentId === filter);
  return chosen.length ? chosen : [...computers];
}

/** Merge each computer's Inbox into one; "Reconnecting" follows only the main area's computer, while other computers' disconnections show as offline dots on group headers. */
export function mergeInboxes(
  computers: readonly Computer[],
  states: readonly InboxState[],
): InboxState {
  const inboxes = states.flatMap(({ inbox }) => (inbox ? [inbox] : []));
  const approvals = inboxes.flatMap(({ approvals }) => approvals ?? []);
  const fallbacks = inboxes.flatMap(({ fallback }) => fallback ?? []);
  const entries: InboxEntry[] = inboxes.flatMap(({ entries }) => entries);
  const current = computers.findIndex((computer) => computer.current);
  const handoff = (current >= 0 ? states[current]?.inbox : undefined)?.handoff;
  const inbox: TerminalInbox | undefined = inboxes.length
    ? {
        entries,
        ...(approvals.length && { approvals }),
        fallback: entries.length === 0 && fallbacks.length ? fallbacks : null,
        ...(handoff && { handoff }),
      }
    : undefined;
  const connection = states[current]?.connection;
  return {
    inbox,
    disconnected: current >= 0 && Boolean(states[current]?.disconnected),
    ...(connection && { connection }),
  };
}
