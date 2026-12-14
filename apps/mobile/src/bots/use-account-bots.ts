import { useRefreshAccountEnvironments } from "@sigo/accounts/headless";
import type { answerDecisionCard, replyDecisionCard } from "@sigo/bots/client";
import type {
  AnswerDecisionCardRequest,
  BotSummary,
  BotTaskInboxEntry,
  CreateBotRequest,
  ReplyDecisionCardRequest,
} from "@sigo/bots/contract";
import { botActions, createBotOnEnvironment, useAccountBotQueries } from "@sigo/bots/headless";
import type { CloudUsageSummary } from "@sigo/cloud-environments/contract";
import {
  cloudUsageQueryOptions,
  useProvisionCloudEnvironment,
} from "@sigo/cloud-environments/headless";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { randomUUID } from "expo-crypto";

import type { AccountComputer } from "../inbox/account-inbox-feed.ts";
import type { AccountBotEntry } from "./bot-preferences.ts";
import { mobileCloudOptions } from "./cloud-snapshots.ts";
import { mobileBotTarget } from "./mobile-bot-target.ts";

export interface AccountBotsSnapshot {
  readonly entries: readonly AccountBotEntry[];
  readonly inboxTasks: readonly BotTaskInboxEntry[];
  readonly cloudUsage: CloudUsageSummary | undefined;
  readonly loading: boolean;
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
  computers: readonly AccountComputer[] | undefined,
  active: boolean,
  currentEnvironmentId?: string,
): AccountBotsSnapshot {
  const queryClient = useQueryClient();
  const origin = service.origin;
  const cloudClient = () => mobileCloudOptions(service);
  const usage = useQuery(
    cloudUsageQueryOptions(origin, active && computers !== undefined ? cloudClient : undefined, {
      staleTime: 5_000,
      refetchInterval: 10_000,
    }),
  );
  const provision = useProvisionCloudEnvironment(
    origin,
    cloudClient,
    randomUUID,
    useRefreshAccountEnvironments(origin),
  );
  const cloudUsage = usage.data ?? undefined;
  const cloudById = new Map(cloudUsage?.environments.map((env) => [env.environmentId, env]));
  const allComputers = [
    ...(computers ?? []),
    ...(cloudUsage?.environments ?? [])
      .filter((env) => !computers?.some((computer) => computer.id === env.environmentId))
      .map((env) => ({
        id: env.environmentId,
        name: env.name,
        online: env.state === "running" && !cloudUsage?.exhausted,
      })),
  ];

  const targets = allComputers.map((computer) => {
    const cloud = cloudById.get(computer.id);
    const quotaExhausted = Boolean(cloud && cloudUsage?.exhausted);
    return Object.assign(mobileBotTarget(service, computer.id), {
      name: computer.name,
      quotaExhausted,
      avoidWake:
        computer.id !== currentEnvironmentId ||
        !computer.online ||
        quotaExhausted ||
        (cloud !== undefined && cloud.state !== "running"),
    });
  });
  const { catalogs, entries: inboxTasks } = useAccountBotQueries(
    targets,
    active && computers !== undefined && !usage.isPending,
  );

  const entries = targets.flatMap((target, index) => {
    const catalog = catalogs[index]?.data;
    return (catalog?.bots ?? []).map((bot) => ({
      environmentId: target.environmentId,
      environmentName: catalog?.computerName ?? target.name,
      online: !target.avoidWake && catalog?.source === "live",
      queuedEvents: catalog?.queuedCount ?? 0,
      quotaExhausted:
        target.quotaExhausted ||
        Boolean(catalog?.quotaExhausted) ||
        bot.status === "quota_exhausted",
      bot,
    }));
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
    cloudUsage,
    loading:
      active &&
      (usage.isPending || (catalogs.length > 0 && catalogs.every((query) => query.isPending))),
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
