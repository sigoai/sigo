import type { BotDecisionAnswer, CoreTerminalRef, CreateBotRequest } from "@sigo/bots/contract";
import {
  botActions,
  botMutationPolicy,
  createBotOnEnvironment,
  botListStatus,
  useAccountBotQueries,
  useBotConversationSubscription,
  useBotMutations,
  useLocalTaskCards,
  type BotActionTarget,
  type BotsProblem,
  type LocalTaskReach,
} from "@sigo/bots/headless";
import type { CloudEnvironmentState } from "@sigo/cloud-environments/contract";
import { createPersistedStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";

import { useNow } from "../../ui/lib/clock.tsx";
import {
  fetchDecryptedArchivePage,
  fetchDecryptedBotPresence,
  fetchDecryptedBotReadSnapshot,
  syncEnvironmentSnapshotKey,
  useCloudUsage,
} from "../cloud/cloud-api.ts";
import type { DesktopHost } from "../desktop-host/desktop-host.ts";
import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";
import { computerClient, environmentKey } from "../environment/environment-api.ts";
import {
  useEnvironmentContext,
  type EnvironmentSession,
} from "../environment/environment-context.ts";
import { useEnvironmentTopology } from "../environment/environment-projection.ts";
import { localPreferenceStorage } from "../preferences/local-preference-storage.ts";

const sidebarHidden = createPersistedStore({
  key: { name: "sigo:bots-sidebar-hidden", medium: "localStorage", retention: "device" },
  schema: z.boolean(),
  defaultValue: false,
  register: true,
  storage: localPreferenceStorage,
});

function setBotSidebarHidden(hidden: boolean) {
  try {
    sidebarHidden.setState(hidden);
  } catch {
    // Keep the current sidebar visibility when storage rejects the update.
  }
}

export function useBotsSidebarHidden() {
  return {
    hidden: useStore(sidebarHidden, (value) => value),
    hide: () => setBotSidebarHidden(true),
    show: () => setBotSidebarHidden(false),
  };
}

/** A stuck link must not leave a click without an answer. */
const mutationSignal = (timeout: number) => AbortSignal.timeout(timeout);

function webBotTarget(
  workbench: EnvironmentSession,
  desktopHost: DesktopHost | undefined,
  environmentId: string,
): BotActionTarget {
  const client = computerClient(workbench, environmentId);
  return {
    environmentId,
    environmentKey: environmentKey(client.target),
    rpc: client.rpc,
    mutationSignal,
    snapshots: {
      readPresence: () => fetchDecryptedBotPresence(workbench, environmentId, desktopHost),
      readConversation: (botId) =>
        fetchDecryptedBotReadSnapshot(workbench, environmentId, botId, desktopHost),
      readArchivePage: (botId, pageId) =>
        fetchDecryptedArchivePage(workbench, environmentId, botId, pageId, desktopHost),
    },
    syncSnapshotKey: () => syncEnvironmentSnapshotKey(client, workbench.service),
  };
}

export interface EnvironmentBotPresenceMeta {
  readonly environmentId: string;
  readonly computerName: string;
  readonly offline: boolean;
  readonly queuedCount: number;
  readonly isCloud: boolean;
  readonly cloudState?: CloudEnvironmentState | undefined;
  readonly quotaExhausted: boolean;
}

/** One computer that is online while its Bots are unavailable. */
export interface UnavailableBots {
  readonly environmentId: string;
  readonly computerName: string;
  readonly problem: BotsProblem;
  readonly retry: () => void;
}

export interface AccountBotEnvironmentInput {
  readonly environmentId: string;
  readonly name?: string | undefined;
  readonly offline?: boolean | undefined;
  readonly isCloud?: boolean | undefined;
  readonly cloudState?: CloudEnvironmentState | undefined;
  readonly quotaExhausted?: boolean | undefined;
}

export function useAccountBots(
  environmentIds: readonly string[],
  envMeta: readonly AccountBotEnvironmentInput[] = [],
  /** False reads cached catalogs only: no catalog stream or request starts (Command palette, ADR-0065). */
  live = true,
) {
  const workbench = useEnvironmentContext();
  return useAccountBotsFrom(workbench, workbench.environmentId, environmentIds, envMeta, live);
}

/**
 * Bots of these computers for a page that may have no computer open. Only `openEnvironmentId` gets
 * live requests; the others answer from their snapshots, so none is asked for approval.
 */
export function useAccountBotsFrom(
  /** Reaches the account's computers; undefined while the account has none. */
  workbench: EnvironmentSession | undefined,
  openEnvironmentId: string | undefined,
  environmentIds: readonly string[],
  envMeta: readonly AccountBotEnvironmentInput[],
  live = true,
) {
  const desktopHost = useDesktopHost();
  const usage = useCloudUsage().data;
  const cloudById = new Map(usage?.environments.map((env) => [env.environmentId, env]));
  const metaById = new Map(envMeta.map((item) => [item.environmentId, item]));
  // The usage only adds quota and cloud state. Bots never wait for it: opening a computer does not wake its container.
  const targets = environmentIds.flatMap((id) => {
    if (!workbench) return [];
    const meta = metaById.get(id);
    const cloud = cloudById.get(id);
    const isCloud = Boolean(meta?.isCloud || cloud);
    const cloudState = meta?.cloudState ?? cloud?.state;
    const quotaExhausted = Boolean(meta?.quotaExhausted || (isCloud && usage?.exhausted));
    const avoidWake =
      (live && id !== openEnvironmentId && id !== workbench.localEnvironmentId) ||
      Boolean(meta?.offline) ||
      quotaExhausted ||
      (cloudState !== undefined && cloudState !== "running");
    return Object.assign(webBotTarget(workbench, desktopHost, id), {
      name: meta?.name ?? cloud?.name ?? "This computer",
      isCloud,
      cloudState,
      quotaExhausted,
      avoidWake,
    });
  });
  const { catalogs, entries, localTasks, problems, retry, retryComputer } = useAccountBotQueries(
    targets,
    live,
  );
  const unavailable: UnavailableBots[] = [];
  const presenceByEnv = new Map<string, EnvironmentBotPresenceMeta>();
  const bots = targets.flatMap((target, index) => {
    const data = catalogs[index]?.data;
    const problem = problems[index];
    // The name in the account; a snapshot has the one from when it was written.
    const computerName =
      metaById.get(target.environmentId)?.name ??
      cloudById.get(target.environmentId)?.name ??
      data?.computerName ??
      target.name;
    if (problem)
      unavailable.push({
        environmentId: target.environmentId,
        computerName,
        problem,
        retry: () => retryComputer(target.environmentKey),
      });
    presenceByEnv.set(target.environmentId, {
      environmentId: target.environmentId,
      computerName,
      offline: target.avoidWake || (data?.source === "snapshot" && !problem),
      queuedCount: data?.queuedCount ?? 0,
      isCloud: target.isCloud,
      cloudState: target.cloudState,
      quotaExhausted: target.quotaExhausted || Boolean(data?.quotaExhausted),
    });
    return data?.bots ?? [];
  });
  bots.sort((a, b) => b.lastActivityAt - a.lastActivityAt || b.createdAt - a.createdAt);
  return {
    bots,
    entries,
    localTasks,
    presenceByEnv,
    unavailable,
    // `unavailable` already speaks for the computers that it names.
    status: botListStatus(catalogs.filter((_catalog, index) => !problems[index])),
    retry,
  };
}

export function useBotInboxActions() {
  const workbench = useEnvironmentContext();
  const desktopHost = useDesktopHost();
  const queryClient = useQueryClient();
  const usage = useCloudUsage().data;
  const actions = (environmentId: string, botId: string) => {
    const cloud = usage?.environments.find((item) => item.environmentId === environmentId);
    return botActions(
      queryClient,
      {
        ...webBotTarget(workbench, desktopHost, environmentId),
        avoidWake: !!cloud && (cloud.state !== "running" || Boolean(usage?.exhausted)),
      },
      botId,
    );
  };

  const markTaskRead = useMutation({
    ...botMutationPolicy,
    mutationFn: ({
      environmentId,
      botId,
      taskId,
    }: {
      environmentId: string;
      botId: string;
      taskId: string;
    }) => actions(environmentId, botId).updateTask({ taskId, action: "mark_read" }),
  });

  const answerCard = useMutation({
    ...botMutationPolicy,
    mutationFn: ({
      environmentId,
      botId,
      ...request
    }: {
      environmentId: string;
      botId: string;
      cardId: string;
      expectedVersion: number;
      answer: BotDecisionAnswer;
      deviceLabel?: string | undefined;
    }) => actions(environmentId, botId).answer(request),
  });

  const replyCard = useMutation({
    ...botMutationPolicy,
    mutationFn: ({
      environmentId,
      botId,
      ...request
    }: {
      environmentId: string;
      botId: string;
      cardId: string;
      text: string;
    }) =>
      actions(environmentId, botId).reply({
        ...request,
        operationId: `queue_${crypto.randomUUID()}`,
      }),
  });

  const openPreview = useMutation({
    ...botMutationPolicy,
    mutationFn: ({
      environmentId,
      botId,
      ...request
    }: {
      environmentId: string;
      botId: string;
      proofId: string;
      wake?: boolean | undefined;
    }) => actions(environmentId, botId).preview(request),
  });

  const fetchProofDiff = ({
    environmentId,
    botId,
    ...request
  }: {
    environmentId: string;
    botId: string;
    proofId: string;
    filePath?: string | undefined;
  }) =>
    actions(environmentId, botId).diff({
      proofId: request.proofId,
      ...(request.filePath !== undefined && { filePath: request.filePath }),
    });

  return { markTaskRead, answerCard, replyCard, openPreview, fetchProofDiff };
}

export function useCreateBotMutation(environmentId: string) {
  const workbench = useEnvironmentContext();
  const desktopHost = useDesktopHost();
  const queryClient = useQueryClient();
  return useMutation({
    ...botMutationPolicy,
    mutationFn: ({
      targetEnvironmentId,
      ...request
    }: CreateBotRequest & {
      readonly targetEnvironmentId?: string | undefined;
    }) =>
      createBotOnEnvironment(
        queryClient,
        webBotTarget(workbench, desktopHost, targetEnvironmentId ?? environmentId),
        request,
      ),
  });
}

/** The computer of a Bot as far as the account knows it, and whether to leave it asleep. */
export function useBotComputer(environmentId: string) {
  const usage = useCloudUsage().data;
  const cloudEnv = usage?.environments.find((env) => env.environmentId === environmentId);
  const avoidWake = useBotAvoidWake(
    environmentId,
    cloudEnv !== undefined && (cloudEnv.state !== "running" || Boolean(usage?.exhausted)),
  );
  return { cloudEnv, avoidWake };
}

function useBotAvoidWake(environmentId: string, cloudAvoidWake: boolean) {
  const workbench = useEnvironmentContext();
  const client = computerClient(workbench, environmentId);
  const topology = useEnvironmentTopology(client, workbench.host, !cloudAvoidWake);
  return (
    cloudAvoidWake ||
    topology.streamDisconnected ||
    topology.status === "error" ||
    topology.status === "refused" ||
    topology.status === "approval"
  );
}

const newOperationId = () => `web_${crypto.randomUUID()}`;

export function useBotConversation(environmentId: string, botId: string, avoidWake: boolean) {
  const workbench = useEnvironmentContext();
  const desktopHost = useDesktopHost();
  const target = { ...webBotTarget(workbench, desktopHost, environmentId), avoidWake };
  const subscription = useBotConversationSubscription(target, botId, {
    avoidWake,
    includeLiveReplyParts: false,
  });
  const mutations = useBotMutations(target, botId, subscription.conversation, newOperationId);
  const snapshot = subscription.read?.source === "snapshot" ? subscription.read : undefined;
  const offline = avoidWake || snapshot !== undefined;
  return {
    target,
    ...subscription,
    ...mutations,
    /** How far its Local Tasks can be read and answered now. */
    tasksReach: { live: !offline && subscription.read?.source === "live", offline },
    readOnlySource: avoidWake || snapshot ? ("snapshot" as const) : ("live" as const),
    offlineComputerName:
      snapshot?.presence?.plaintext?.environmentName ?? snapshot?.snapshot.environmentName,
    offlineQueuedCount: snapshot?.presence?.queuedCount ?? 0,
  };
}

/** The Local Tasks of a Bot whose computer is followed, which also tells of every change to them. */
export function useBotLocalTasks(
  environmentId: string,
  botId: string,
  {
    live,
    offline,
    computerName,
    isCloud,
  }: Pick<LocalTaskReach, "live" | "offline"> & {
    readonly computerName: string;
    readonly isCloud: boolean;
  },
) {
  const workbench = useEnvironmentContext();
  const desktopHost = useDesktopHost();
  const now = useNow();
  const target = webBotTarget(workbench, desktopHost, environmentId);
  const tasks = useLocalTaskCards(
    target,
    botId,
    {
      live,
      offline,
      computer: isCloud ? { kind: "cloud" } : { kind: "own", name: computerName },
      now,
    },
    newOperationId,
  );
  const topology = useEnvironmentTopology(
    computerClient(workbench, environmentId),
    workbench.host,
    !offline,
  );
  /** Whether the terminal still exists: only then is there something to open. */
  function hasTerminal({ coreId, terminalId }: CoreTerminalRef): boolean {
    const core = topology.projection?.directory.cores.find((item) => item.coreId === coreId);
    return Boolean(core?.terminals.some((terminal) => terminal.terminalId === terminalId));
  }
  const place = { environmentId, computer: computerName, live };
  return { ...tasks, target, place, hasTerminal };
}

export type BotLocalTasks = ReturnType<typeof useBotLocalTasks>;
