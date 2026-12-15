import { botConversationRejection, type BotApiTransport } from "@sigo/bots/client";
import {
  BOT_MODEL_NOT_READY_STATUS,
  type BotDecisionAnswer,
  type CreateBotRequest,
} from "@sigo/bots/contract";
import {
  botActions,
  botMutationPolicy,
  createBotOnEnvironment,
  useAccountBotQueries,
  useBotConversationSubscription,
  useBotMutations,
  type BotActionTarget,
} from "@sigo/bots/headless";
import type { CloudEnvironmentState } from "@sigo/cloud-environments/contract";
import { createLoopbackChannelCarrier } from "@sigo/relay/channel-client";
import { createPersistedStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { HTTPError } from "ky";
import { z } from "zod";

import { pageOrigin } from "../account/page-location.ts";
import {
  fetchDecryptedArchivePage,
  fetchDecryptedBotPresence,
  fetchDecryptedBotReadSnapshot,
  syncEnvironmentSnapshotKey,
  useCloudUsage,
} from "../cloud/cloud-api.ts";
import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { DAEMON_PROTOCOL } from "../environment/daemon-protocol.ts";
import {
  computerClient,
  environmentKey,
  type EnvironmentClient,
} from "../environment/environment-api.ts";
import { useEnvironmentTopology } from "../environment/environment-projection.ts";
import { localPreferenceStorage } from "../preferences/local-preference-storage.ts";
import { useWorkbench, type Workbench } from "../workbench/workbench-context.ts";

/** Build a `BotApiTransport` over an `EnvironmentClient` (proof-free for local owner, `bots` proof via Relay). */
export function createWebBotTransport(client: EnvironmentClient): BotApiTransport {
  const orpcTransport: BotApiTransport = {
    async postJson(path, body, signal) {
      try {
        return await client.api
          .post(path, {
            json: { ...body },
            ...(signal && { signal }),
          })
          .json();
      } catch (error) {
        if (error instanceof HTTPError) {
          const response = error.response;
          if (response.status === 404 || response.status === 409) {
            const problem: unknown = await response
              .clone()
              .json()
              .catch(() => undefined);
            const code =
              typeof problem === "object" && problem !== null && "error" in problem
                ? problem.error
                : undefined;
            throw botConversationRejection(path, response.status, code) ?? error;
          }
        }
        throw error;
      }
    },
    async openStream(path, body, signal) {
      return client.api.post(path, {
        json: { ...body },
        ...(signal && { signal }),
        timeout: false,
        throwHttpErrors: false,
      });
    },
  };

  if (DAEMON_PROTOCOL !== "proto" || client.target.via !== "local") {
    return orpcTransport;
  }

  return {
    async postJson(path, body, signal) {
      const { createProtoBotTransport, PROTO_BOT_PATHS } = await import("@sigo/bots/proto");
      if (!PROTO_BOT_PATHS.has(path)) {
        return orpcTransport.postJson(path, body, signal);
      }
      const transport = createProtoBotTransport(
        (active) =>
          createLoopbackChannelCarrier(
            new URL(pageOrigin()),
            active ?? new AbortController().signal,
          ),
        orpcTransport,
      );
      return transport.postJson(path, body, signal);
    },
    openStream(path, body, signal) {
      return orpcTransport.openStream(path, body, signal);
    },
  };
}

/** Whether a send failed because Host daemon refused it: the Bot model is not `Ready` (ADR-0057). */
export function isModelNotReadyRefusal(error: unknown): boolean {
  return error instanceof HTTPError && error.response.status === BOT_MODEL_NOT_READY_STATUS;
}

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

function webBotTarget(
  workbench: Workbench,
  bridge: DesktopWorkbench | undefined,
  environmentId: string,
): BotActionTarget {
  const client = computerClient(workbench, environmentId);
  return {
    environmentId,
    environmentKey: environmentKey(client.target),
    transport: createWebBotTransport(client),
    snapshots: {
      readPresence: () => fetchDecryptedBotPresence(workbench, environmentId, bridge),
      readConversation: (botId) =>
        fetchDecryptedBotReadSnapshot(workbench, environmentId, botId, bridge),
      readArchivePage: (botId, pageId) =>
        fetchDecryptedArchivePage(workbench, environmentId, botId, pageId, bridge),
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
  const workbench = useWorkbench();
  const bridge = useDesktopBridge();
  const cloudUsage = useCloudUsage();
  const usage = cloudUsage.data;
  const cloudById = new Map(usage?.environments.map((env) => [env.environmentId, env]));
  const metaById = new Map(envMeta.map((item) => [item.environmentId, item]));
  const targets = environmentIds
    .filter(
      (id) => id === workbench.localEnvironmentId || !(cloudUsage.signedIn && cloudUsage.isPending),
    )
    .map((id) => {
      const meta = metaById.get(id);
      const cloud = cloudById.get(id);
      const isCloud = Boolean(meta?.isCloud || cloud);
      const cloudState = meta?.cloudState ?? cloud?.state;
      const quotaExhausted = Boolean(meta?.quotaExhausted || (isCloud && usage?.exhausted));
      const avoidWake =
        (live && id !== workbench.environmentId && id !== workbench.localEnvironmentId) ||
        Boolean(meta?.offline) ||
        quotaExhausted ||
        (cloudState !== undefined && cloudState !== "running");
      return Object.assign(webBotTarget(workbench, bridge, id), {
        name: meta?.name ?? cloud?.name ?? "This computer",
        isCloud,
        cloudState,
        quotaExhausted,
        avoidWake,
      });
    });
  const { catalogs, entries } = useAccountBotQueries(targets, live);
  const presenceByEnv = new Map<string, EnvironmentBotPresenceMeta>();
  const bots = targets.flatMap((target, index) => {
    const data = catalogs[index]?.data;
    presenceByEnv.set(target.environmentId, {
      environmentId: target.environmentId,
      computerName: data?.computerName ?? target.name,
      offline: target.avoidWake || data?.source === "snapshot",
      queuedCount: data?.queuedCount ?? 0,
      isCloud: target.isCloud,
      cloudState: target.cloudState,
      quotaExhausted: target.quotaExhausted || Boolean(data?.quotaExhausted),
    });
    return data?.bots ?? [];
  });
  bots.sort((a, b) => b.lastActivityAt - a.lastActivityAt || b.createdAt - a.createdAt);
  return { bots, entries, presenceByEnv };
}

export function useBotInboxActions() {
  const workbench = useWorkbench();
  const bridge = useDesktopBridge();
  const queryClient = useQueryClient();
  const usage = useCloudUsage().data;
  const actions = (environmentId: string, botId: string) => {
    const cloud = usage?.environments.find((item) => item.environmentId === environmentId);
    return botActions(
      queryClient,
      {
        ...webBotTarget(workbench, bridge, environmentId),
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
  const workbench = useWorkbench();
  const bridge = useDesktopBridge();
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
        webBotTarget(workbench, bridge, targetEnvironmentId ?? environmentId),
        request,
      ),
  });
}

export function useBotAvoidWake(environmentId: string, cloudAvoidWake: boolean, active: boolean) {
  const workbench = useWorkbench();
  const client = computerClient(workbench, environmentId);
  const topology = useEnvironmentTopology(client, workbench.host, active && !cloudAvoidWake);
  return (
    cloudAvoidWake ||
    topology.streamDisconnected ||
    topology.status === "error" ||
    topology.status === "refused" ||
    topology.status === "approval"
  );
}

export function useBotConversation(
  environmentId: string,
  botId: string,
  { avoidWake, active }: { readonly avoidWake: boolean; readonly active: boolean },
) {
  const workbench = useWorkbench();
  const bridge = useDesktopBridge();
  const target = { ...webBotTarget(workbench, bridge, environmentId), avoidWake };
  const subscription = useBotConversationSubscription(target, botId, {
    avoidWake,
    active,
    includeLiveReplyParts: false,
  });
  const mutations = useBotMutations(
    target,
    botId,
    subscription.conversation,
    () => `web_${crypto.randomUUID()}`,
  );
  const snapshot = subscription.read?.source === "snapshot" ? subscription.read : undefined;
  return {
    ...subscription,
    ...mutations,
    isLoading: !active || subscription.isLoading,
    readOnlySource: avoidWake || snapshot ? ("snapshot" as const) : ("live" as const),
    offlineComputerName:
      snapshot?.presence?.plaintext?.environmentName ?? snapshot?.snapshot.environmentName,
    offlineQueuedCount: snapshot?.presence?.queuedCount ?? 0,
  };
}
