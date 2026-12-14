import { localWorkbenchUrl } from "@sigo/access/server";
import type { LocalOwnerAuth } from "@sigo/access/server";
import { reportCores } from "@sigo/environment/server";
import type { CoreSource } from "@sigo/environment/server";

import { ownerAccess } from "./api-context.ts";
import type { BotRuntime } from "./bot-runtime.ts";
import type { CloudReporter } from "./cloud-reporter.ts";
import {
  conversationsRecordTransport,
  type ConversationsChannels,
} from "./conversations-channel.ts";
import type { HostDaemon } from "./daemon-contract.ts";
import type { DaemonHttp } from "./daemon-http.ts";
import type { FilesChannels } from "./files-channel.ts";
import type { LivePreviewBroker } from "./live-preview.ts";
import type { RuntimeSupervisor } from "./runtime-supervisor.ts";
import type { TerminalDataChannels } from "./terminal-data-channel.ts";

export interface HostDaemonFacadeOptions {
  readonly port: number;
  readonly acceptChannel: HostDaemon["acceptChannel"];
  readonly openLocalChannel: HostDaemon["openLocalChannel"];
  readonly credential: ReturnType<LocalOwnerAuth["publish"]>;
  readonly getLivePreview: () => LivePreviewBroker | undefined;
  readonly runtimeSupervisor: RuntimeSupervisor | undefined;
  readonly cloudReporter: CloudReporter | undefined;
  readonly computeNextScheduledWakeAt: () => number | null;
  readonly coreSource: (readOnly?: boolean) => Promise<CoreSource>;
  readonly environmentId: string;
  readonly loadBotRuntime: () => Promise<BotRuntime>;
  readonly http: DaemonHttp;
  readonly shutdown: AbortSignal;
  readonly watchCore: (controller: AbortController) => () => void;
  readonly dataChannels: TerminalDataChannels;
  readonly filesChannels: FilesChannels;
  readonly conversationsChannels: ConversationsChannels;
  stop(options?: { readonly drainMs?: number | undefined }): Promise<void>;
  readonly issueToken: () => string;
}

/** The `HostDaemon` public surface over an already-started runtime. */
export function createHostDaemonFacade(deps: HostDaemonFacadeOptions): HostDaemon {
  const {
    port,
    credential,
    getLivePreview,
    runtimeSupervisor,
    cloudReporter,
    computeNextScheduledWakeAt,
    coreSource,
    environmentId,
    loadBotRuntime,
    http,
    watchCore,
    dataChannels,
    filesChannels,
    conversationsChannels,
  } = deps;
  return {
    port,
    livePreviewOrigin: () => getLivePreview()?.isolatedOrigin(),
    localWorkbenchUrl: () => localWorkbenchUrl(credential, deps.issueToken()),
    core: async (signal) => reportCores(await coreSource(), signal),
    environmentId,
    getNextScheduledWakeAt: computeNextScheduledWakeAt,
    reportCloudHeartbeatNow: (delta) =>
      cloudReporter
        ? cloudReporter.reportHeartbeatNow(delta)
        : Promise.resolve({ sent: false, quotaExhausted: false, warning80: false }),
    reportCloudHibernateNow: () =>
      cloudReporter ? cloudReporter.reportHibernateNow() : Promise.resolve(false),
    publishBotSnapshotsNow: async () =>
      runtimeSupervisor?.publishSnapshots() ??
      (await loadBotRuntime()).botSnapshots.publishAllNow(),
    ...(runtimeSupervisor && { upgradeWorkers: () => runtimeSupervisor.upgrade() }),
    acceptChannel: deps.acceptChannel,
    openLocalChannel: deps.openLocalChannel,
    openLocalRecords(cookie, transport) {
      if (deps.shutdown.aborted) return undefined;
      const caller = http.localOwnerCaller(cookie);
      if (!caller) return undefined;
      const owner = ownerAccess(caller, { watchCore });
      if (!owner.active()) return undefined;
      return dataChannels.open(owner, transport);
    },
    openLocalFiles(cookie, transport) {
      if (deps.shutdown.aborted) return undefined;
      const caller = http.localOwnerCaller(cookie);
      if (!caller) return undefined;
      const owner = ownerAccess(caller, { watchCore });
      if (!owner.active()) return undefined;
      return filesChannels.open(owner, transport);
    },
    openLocalConversations(cookie, transport) {
      if (deps.shutdown.aborted) return undefined;
      const caller = http.localOwnerCaller(cookie);
      if (!caller) return undefined;
      const owner = ownerAccess(caller, { watchCore });
      if (!owner.active()) return undefined;
      return conversationsChannels.open(owner, conversationsRecordTransport(transport));
    },
    stop: (stopOptions) => deps.stop(stopOptions),
  };
}
