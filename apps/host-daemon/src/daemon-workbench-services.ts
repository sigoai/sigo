import {
  loadAccountLink,
  RemoteRepositoryProjector,
  RepositoryProjector,
  type CoreSessions,
} from "@sigo/environment/server";
import { environmentName } from "@sigo/environment/server";
import { InboxMarks, type InboxMarks as InboxMarksType } from "@sigo/notifications/server";
import type { TerminalTarget } from "@sigo/terminals/server";
import {
  AgentProjection,
  HandoffTracker,
  ScratchTerminals,
  TerminalControl,
  listTerminals,
} from "@sigo/terminals/server";

import { classifyNativeCaller } from "./agent-context.ts";
import { cacheLocalAgents } from "./cli-agent-cache.ts";
import { ConversationsChannels } from "./conversations-channel.ts";
import type { HostDaemonOptions } from "./daemon-contract.ts";
import { backgroundFailed } from "./daemon-contract.ts";
import { FilesChannels } from "./files-channel.ts";
import { LayoutWatchHub } from "./layout-watch.ts";
import { OperationApprovals } from "./operation-approvals.ts";
import { TerminalDataChannels } from "./terminal-data-channel.ts";
import { TerminalReruns } from "./terminal-rerun.ts";
import type { WorkbenchRepositories, WorkbenchTarget } from "./workbench.ts";

export interface DaemonWorkbenchServicesOptions {
  readonly options: HostDaemonOptions;
  readonly coreSessions: CoreSessions;
  readonly environmentId: string;
  readonly shutdown: AbortSignal;
  readonly stateDirectory: string;
  readonly codexReports: string;
  readonly chatBridges: string;
}

/** Per-request workbench services: projections, channels, Inbox, approvals, and control arbitration. */
export interface DaemonWorkbenchServices {
  readonly sharedProjection: NonNullable<CoreSessions["projection"]>;
  readonly layoutWatches: LayoutWatchHub;
  readonly agents: AgentProjection;
  readonly repositories: WorkbenchRepositories;
  readonly handoff: HandoffTracker;
  readonly terminalControl: TerminalControl;
  readonly reruns: TerminalReruns;
  readonly scratches: ScratchTerminals;
  readonly dataChannels: TerminalDataChannels;
  readonly filesChannels: FilesChannels;
  readonly conversationsChannels: ConversationsChannels;
  readonly handoffReports: {
    focus(target: TerminalTarget | null, since: number): void;
    presence(away: boolean, at: number): void;
  };
  readonly marks: InboxMarksType;
  readonly inbox: ReturnType<InboxMarksType["marked"]>;
  readonly operationApprovals: OperationApprovals;
  readonly inboxWithHandoff: ReturnType<OperationApprovals["attach"]>;
  readonly isDesktopAway: () => boolean | undefined;
  closeRepositories(): void;
}

export function createDaemonWorkbenchServices(
  deps: DaemonWorkbenchServicesOptions,
): DaemonWorkbenchServices {
  const { options, coreSessions, environmentId, codexReports, chatBridges, stateDirectory } = deps;
  const shutdown = { signal: deps.shutdown };

  const projection = coreSessions.projection;
  if (!projection) throw new Error("Host daemon requires shared EnvironmentProjection.");
  const sharedProjection: NonNullable<CoreSessions["projection"]> = projection;
  const layoutWatches = new LayoutWatchHub(sharedProjection, coreSessions);
  const agents = new AgentProjection(coreSessions, environmentId, (core, signal) =>
    layoutWatches.placements(core, signal),
  );
  // Repository projection (ADR-0009): shared component with desktop main process; runs read-only git per Terminal cwd
  // to compute branch, Worktree, and behind count for each Space, sent to Trusted devices on layout reads (which require device proof). Cwd comes from the same Agent projection.
  const repositoryProjector = new RepositoryProjector();
  /** Keep one projector per machine under its current identity: replace in place when the key changes so stale caches are discarded (review M5). */
  const remoteProjectors = new Map<string, { key: string; projector: RemoteRepositoryProjector }>();
  const repositories = {
    subscribe(listener: () => void) {
      const offAgents = agents.subscribe(listener);
      const offGit = repositoryProjector.subscribe(listener);
      return () => {
        offAgents();
        offGit();
      };
    },
    cwds: (coreId: string) => agents.cwds(coreId),
    // Local core uses local git; `hc machine` targets run read-only git on the target machine via core (SIGO-200).
    projectorFor: (target: WorkbenchTarget) => {
      if (!target.machine) return repositoryProjector;
      // Key includes local core, remote ID, and local alias: after a core restart changes ID or `hc machine rename`,
      // the old projector's exec closure would keep targeting the old name/core and must be replaced (SIGO-200 review L2).
      const key = `${target.machine.sourceCoreId}:${target.machine.id}:${target.machine.name}`;
      const existing = remoteProjectors.get(target.machine.id);
      if (existing?.key === key) return existing.projector;
      const projector = new RemoteRepositoryProjector(target.machine);
      remoteProjectors.set(target.machine.id, { key, projector });
      return projector;
    },
  };
  // Handoff: look up Terminal name on departure (Agents use their Inbox title to match mobile Inbox rows); skip if the Terminal is already gone.
  const handoff = new HandoffTracker(environmentId, async (target, signal) => {
    const entry = agents
      .current()
      ?.inbox.entries.find(
        ({ reference }) =>
          reference.coreId === target.coreId && reference.address === target.address,
      );
    if (entry) return entry.title;
    const directory = await listTerminals(coreSessions, environmentId);
    signal.throwIfAborted();
    const terminal = directory.cores
      .find(({ coreId }) => coreId === target.coreId)
      ?.terminals.find(({ address, state }) => address === target.address && state === "live");
    return terminal && (terminal.name || terminal.title || terminal.address);
  });
  // Single TerminalControl per computer (ADR-0014): arbitrates Take control and Observe across desktop window, local browser, and devices.
  // Clear handoff when a device opens the target Terminal (via handoff card or elsewhere); Local owner opening it does not clear handoff.
  const terminalControl = new TerminalControl(coreSessions, environmentId, {
    onObserve: (target, viewer) => {
      if (viewer.kind === "device") handoff.opened(target);
    },
  });
  const reruns = new TerminalReruns(coreSessions, environmentId);
  const scratches = new ScratchTerminals(coreSessions, environmentId);
  // Terminal data channels (SIGO-284, ADR-0028): binary WebSocket on local listener multiplexing multiple Terminals.
  const dataChannels = new TerminalDataChannels({
    terminalControl,
    log: options.log ?? console.log,
    shuttingDown: () => shutdown.signal.aborted,
  });
  // Files channels (ADR-0038, SIGO-420): binary channel for read-only Environment file browsing over loopback, MessagePort, and Relay.
  const filesChannels = new FilesChannels({
    coreSessions,
    agents,
    environmentId,
    shuttingDown: () => shutdown.signal.aborted,
    ...(options.files && { overrides: options.files }),
  });
  // Chat channels (ADR-0012, SIGO-490): read-only Conversation stream over loopback and Relay.
  const conversationsChannels = new ConversationsChannels({
    coreSessions,
    environmentId,
    codexReports,
    chatBridges,
    terminalControl,
    shuttingDown: () => shutdown.signal.aborted,
  });
  /** Most recent away state reported by Local owner (desktop); undefined when never reported (CLI host), treated as away. */
  let desktopAway: boolean | undefined;
  /** Handoff reports (from Local owner via API): desktop's last focused Terminal and computer away state. */
  const handoffReports = {
    focus: (target: TerminalTarget | null, since: number) => handoff.focus(target, since),
    presence(away: boolean, at: number) {
      desktopAway = away;
      handoff.presence(away, at);
    },
  };
  const marks = new InboxMarks(stateDirectory, environmentId, {
    ...(options.inboxSnoozeMs !== undefined && { snoozeMs: options.inboxSnoozeMs }),
    onError: (error) => backgroundFailed("Inbox marks", error),
  });
  // Inbox list, Inbox stream, and push notifications all read from the marked projection.
  const inbox = marks.marked(agents);
  cacheLocalAgents(stateDirectory, inbox, shutdown.signal);
  // Inbox list and Inbox stream also include handoff entries; push notifications ignore handoff.
  const operationApprovals = new OperationApprovals(
    environmentName,
    (caller, signal) => classifyNativeCaller(caller, coreSessions, environmentId, signal),
    shutdown.signal,
    () => {
      const link = loadAccountLink(stateDirectory);
      return link
        ? JSON.stringify([link.service, link.accountId, link.linkedAt.getTime(), link.unlinkedAt])
        : "";
    },
  );
  const inboxWithHandoff = operationApprovals.attach(handoff.attach(inbox));
  // Drop control records when Terminals exit: keep only Terminals still in Inbox (needed only for Quick reply and stale notices).
  agents.subscribe(() => {
    const projected = agents.current();
    if (projected)
      terminalControl.retainRecords(projected.inbox.entries.map(({ reference }) => reference));
  });
  return {
    sharedProjection,
    layoutWatches,
    agents,
    repositories,
    handoff,
    terminalControl,
    reruns,
    scratches,
    dataChannels,
    filesChannels,
    conversationsChannels,
    handoffReports,
    marks,
    inbox,
    operationApprovals,
    inboxWithHandoff,
    isDesktopAway: () => desktopAway,
    closeRepositories: () => repositoryProjector.close(),
  };
}
