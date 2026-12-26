import { useRefreshAccountEnvironments } from "@sigo/accounts/headless";
import type { answerDecisionCard, replyDecisionCard } from "@sigo/bots/client";
import type {
  AnswerDecisionCardRequest,
  BotSummary,
  BotTaskInboxEntry,
  CreateBotRequest,
  ReplyDecisionCardRequest,
  TaskComputerView,
} from "@sigo/bots/contract";
import {
  botActions,
  createBotOnEnvironment,
  useAccountBotQueries,
  type AccountLocalTask,
  type BotListStatus,
} from "@sigo/bots/headless";
import type { CloudUsageSummary } from "@sigo/cloud-environments/contract";
import { useProvisionCloudEnvironment } from "@sigo/cloud-environments/headless";
import { useQueryClient } from "@tanstack/react-query";
import { randomUUID } from "expo-crypto";

import type { AccountComputer } from "../inbox/account-inbox-feed.ts";
import { botComputerOnline, useMobileCloudUsage } from "./bot-computer.ts";
import type { AccountBotEntry } from "./bot-preferences.ts";
import { mobileCloudOptions } from "./cloud-snapshots.ts";
import { mobileBotTarget } from "./mobile-bot-target.ts";

/** A Local Task that waits, and the computer that keeps it. */
export interface WaitingLocalTask {
  readonly task: AccountLocalTask;
  readonly computer: TaskComputerView;
  /** The computer cannot be reached, so nothing can be answered now. */
  readonly offline: boolean;
}

export interface AccountBotsSnapshot {
  readonly entries: readonly AccountBotEntry[];
  readonly inboxTasks: readonly BotTaskInboxEntry[];
  /** The longest wait first. */
  readonly localTasks: readonly WaitingLocalTask[];
  readonly cloudUsage: CloudUsageSummary | undefined;
  readonly status: BotListStatus;
  readonly retry: () => void;
  readonly refresh: () => void;
  readonly provisionCloudEnvironment: () => Promise<string>;
  readonly createBotOnEnvironment: (
    environmentId: string,
    request: CreateBotRequest,
  ) => Promise<BotSummary>;
  readonly answerBotDecision: (
    environmentId: string,
    request: AnswerDecisionCardRequest,
  ) => ReturnType<typeof answerDecisionCard>;
  readonly replyBotDecision: (
    environmentId: string,
    request: ReplyDecisionCardRequest,
  ) => ReturnType<typeof replyDecisionCard>;
}

export function useAccountBots(
  service: URL,
  /** The account's list, and what became of it. */
  directory: {
    readonly computers: readonly AccountComputer[] | undefined;
    readonly failed: boolean;
    readonly retry: () => void;
  },
  active: boolean,
  currentEnvironmentId?: string,
): AccountBotsSnapshot {
  const { computers } = directory;
  const queryClient = useQueryClient();
  const origin = service.origin;
  const cloudClient = () => mobileCloudOptions(service);
  const usage = useMobileCloudUsage(service, active && computers !== undefined);
  const provision = useProvisionCloudEnvironment(
    origin,
    cloudClient,
    randomUUID,
    useRefreshAccountEnvironments(origin),
  );
  const cloudUsage = usage.data ?? undefined;
  const cloudById = new Map(cloudUsage?.environments.map((env) => [env.environmentId, env]));
  // The usage only adds quota and cloud state. Bots never wait for it.
  const targets = (computers ?? []).map((computer) => {
    const cloud = cloudById.get(computer.id);
    const quotaExhausted = Boolean(cloud && cloudUsage?.exhausted);
    const online = botComputerOnline(computer, cloudUsage);
    return Object.assign(mobileBotTarget(service, computer.id), {
      name: computer.name,
      online,
      quotaExhausted,
      // Only the computer in use is connected; the others show their saved Bots.
      avoidWake: computer.id !== currentEnvironmentId || !online,
    });
  });
  const {
    catalogs,
    entries: inboxTasks,
    localTasks: waiting,
    status,
    retry,
  } = useAccountBotQueries(targets, active && computers !== undefined);

  const entries = targets.flatMap((target, index) => {
    const catalog = catalogs[index]?.data;
    return (catalog?.bots ?? []).map((bot) => ({
      environmentId: target.environmentId,
      environmentName: target.name,
      online: target.online,
      queuedEvents: catalog?.queuedCount ?? 0,
      quotaExhausted:
        target.quotaExhausted ||
        Boolean(catalog?.quotaExhausted) ||
        bot.status === "quota_exhausted",
      bot,
    }));
  });
  const localTasks = waiting.flatMap((task): readonly WaitingLocalTask[] => {
    const index = targets.findIndex(({ environmentId }) => environmentId === task.environmentId);
    const target = targets[index];
    if (!target) return [];
    const connected = !target.avoidWake;
    return [
      {
        task,
        computer: cloudById.has(target.environmentId)
          ? { kind: "cloud" }
          : { kind: "own", name: target.name },
        offline: !target.online || (connected && catalogs[index]?.data?.source === "snapshot"),
      },
    ];
  });
  const refresh = () => {
    void usage.refetch();
    for (const catalog of catalogs) void catalog.refetch();
  };
  const actions = (environmentId: string, botId: string) =>
    botActions(
      queryClient,
      targets.find((target) => target.environmentId === environmentId) ??
        mobileBotTarget(service, environmentId),
      botId,
    );

  return {
    entries,
    inboxTasks,
    localTasks,
    cloudUsage,
    ...(computers
      ? { status, retry }
      : { status: directory.failed ? "failed" : "loading", retry: directory.retry }),
    refresh,
    async provisionCloudEnvironment() {
      const created = await provision.mutateAsync({ name: "Cloud computer" });
      return created.environmentId;
    },
    async createBotOnEnvironment(environmentId, request) {
      const created = await createBotOnEnvironment(
        queryClient,
        mobileBotTarget(service, environmentId),
        request,
      );
      return created.bot;
    },
    answerBotDecision: (environmentId, { botId, ...request }) =>
      actions(environmentId, botId).answer(request),
    replyBotDecision: (environmentId, { botId, ...request }) =>
      actions(environmentId, botId).reply(request),
  };
}
