import { useRefreshAccountEnvironments } from "@sigo/accounts/headless";
import type { BotSummary, CreateBotRequest } from "@sigo/bots/contract";
import {
  createBotOnEnvironment,
  useAccountBotQueries,
  useKeptDelivery,
  type BotListStatus,
} from "@sigo/bots/headless";
import type { CloudUsageSummary } from "@sigo/cloud-environments/contract";
import { useProvisionCloudEnvironment } from "@sigo/cloud-environments/headless";
import { updateModelSlots } from "@sigo/model-access/client";
import type { ModelSlotTarget } from "@sigo/model-access/contract";
import { useQueryClient } from "@tanstack/react-query";
import { randomUUID } from "expo-crypto";
import { useEffect } from "react";

import type { AccountComputer } from "../inbox/account-inbox-feed.ts";
import { accountBotsStore } from "./account-bots-store.ts";
import { alertModelNotSwitched } from "./alert-model-not-switched.ts";
import { botComputerOnline, useMobileCloudUsage } from "./bot-computer.ts";
import { botOutgoing } from "./bot-outgoing.ts";
import type { AccountBotEntry } from "./bot-rows.ts";
import { mobileCloudOptions } from "./cloud-snapshots.ts";
import { mobileBotTarget } from "./mobile-bot-target.ts";

export interface AccountBotsSnapshot {
  readonly entries: readonly AccountBotEntry[];
  readonly cloudUsage: CloudUsageSummary | undefined;
  readonly status: BotListStatus;
  readonly retry: () => void;
  readonly refresh: () => void;
  readonly provisionCloudEnvironment: () => Promise<string>;
  readonly createBotOnEnvironment: (
    environmentId: string,
    request: CreateBotRequest,
    /** The model that was chosen for it; without one the computer picks. */
    brain?: ModelSlotTarget,
  ) => Promise<BotSummary>;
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
  const { catalogs, status, retry } = useAccountBotQueries(
    targets,
    active && computers !== undefined,
  );

  // What this phone keeps goes to every computer that is online, not only to the one in use.
  useKeptDelivery(
    targets.map((target) => ({
      target,
      online: target.online && !target.quotaExhausted,
      bots: () => botOutgoing.botsWithKept(origin, target.environmentId),
    })),
    active,
  );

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
  useEffect(() => {
    accountBotsStore.setState(entries, true);
    return () => {
      accountBotsStore.setState([], true);
    };
  }, [entries]);
  const refresh = () => {
    void usage.refetch();
    for (const catalog of catalogs) void catalog.refetch();
  };
  return {
    entries,
    cloudUsage,
    ...(computers
      ? { status, retry }
      : { status: directory.failed ? "failed" : "loading", retry: directory.retry }),
    refresh,
    async provisionCloudEnvironment() {
      const created = await provision.mutateAsync({ name: "Cloud computer" });
      return created.environmentId;
    },
    async createBotOnEnvironment(environmentId, request, brain) {
      const target = mobileBotTarget(service, environmentId);
      const created = await createBotOnEnvironment(queryClient, target, request);
      // The Bot is there already, so a model that did not arrive is said and never undoes it.
      if (brain)
        await updateModelSlots(target.rpc, { botId: created.bot.id, brain }).catch(
          alertModelNotSwitched,
        );
      return created.bot;
    },
  };
}
