// New Bot on the phone (IOSBotNew board, decisions 0052 and 0245): a name to type, and rows that are already answered.
import {
  DEFAULT_NEW_BOT_AVATAR,
  DEFAULT_NEW_BOT_NAME,
  buildNewBotCreateRequest,
  nextBotAvatar,
  type BotAvatar as BotAvatarModel,
  type BotRuntimeTarget,
  type CreateBotRequest,
} from "@sigo/bots/contract";
import type { CloudUsageSummary } from "@sigo/cloud-environments/contract";
import {
  resolveNewBotCreateDisabledReason,
  resolveNewBotRuntimeChoice,
} from "@sigo/cloud-environments/headless";
import {
  autoPickedCodingPlan,
  codingPlanTarget,
  type ModelSlotTarget,
} from "@sigo/model-access/contract";
import { modelAccessOverviewQueryOptions } from "@sigo/model-access/headless";
import { useQueries } from "@tanstack/react-query";
import { useState } from "react";

import { relayConnectionFor } from "../environment/relay.ts";
import type { AccountComputer } from "../inbox/account-inbox-feed.ts";
import { Sheet, type SheetController } from "../ui/index.ts";
import { NewBotForm, type NewBotPage } from "./new-bot-form.tsx";
import { useDiscoveryRefreshOnMount } from "./use-discovery-refresh.ts";

/** Resolves with where to go next, to run once the sheet has left. */
export type NewBotController = SheetController<() => void>;

export interface NewBotProps {
  readonly service: URL;
  readonly computers: readonly AccountComputer[];
  readonly cloudUsage?: CloudUsageSummary | undefined;
  readonly existingCount: number;
  readonly onUpgrade?: (() => void) | undefined;
  readonly onProvisionCloud?: (() => Promise<string>) | undefined;
  /** Creates it with what was chosen, and resolves with its id. Without a model the computer picks a ready plan. */
  readonly onCreate: (
    environmentId: string,
    request: CreateBotRequest,
    brain: ModelSlotTarget | undefined,
  ) => Promise<string>;
  readonly onCreated: (environmentId: string, botId: string) => void;
}

export function NewBotSheet({
  controller,
  ...props
}: NewBotProps & { readonly controller: NewBotController }) {
  const { onCreated, onUpgrade } = props;
  return (
    <Sheet controller={controller} testID="new-bot-sheet">
      <NewBotBody
        {...props}
        onCreated={(...created) => controller.confirm(() => onCreated(...created))}
        onUpgrade={onUpgrade && (() => controller.confirm(onUpgrade))}
        onClose={controller.cancel}
      />
    </Sheet>
  );
}

/** The sheet mounts this anew each time it opens, so every New Bot starts from the defaults. */
export function NewBotBody({
  service,
  computers,
  cloudUsage,
  existingCount,
  onClose,
  onUpgrade,
  onProvisionCloud,
  onCreate,
  onCreated,
}: NewBotProps & { readonly onClose: () => void }) {
  const cloudIds = new Set((cloudUsage?.environments ?? []).map((env) => env.environmentId));
  const own = computers.filter(({ id }) => !cloudIds.has(id));
  const online = own.filter((item) => item.online);

  const [page, setPage] = useState<NewBotPage>("form");
  const [name, setName] = useState(DEFAULT_NEW_BOT_NAME);
  const [avatar, setAvatar] = useState<BotAvatarModel>(() => avatarForCount(existingCount));
  const [selectedRuntime, setSelectedRuntime] = useState<BotRuntimeTarget>();
  const [computerId, setComputerId] = useState<string>();
  const [chosenBrain, setChosenBrain] = useState<ModelSlotTarget>();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();

  const computer = own.find(({ id }) => id === computerId) ?? online[0] ?? own[0];
  const choice = resolveNewBotRuntimeChoice({
    hasOnlineLocal: online.length > 0,
    ...(computer && { computerName: computer.name }),
    cloudUsage,
  });
  const runtime =
    selectedRuntime === "cloud" && choice.cloud.locked
      ? choice.defaultRuntime
      : (selectedRuntime ?? choice.defaultRuntime);

  const asked = runtime === "local" && computer?.online ? computer.id : undefined;
  const connection = asked === undefined ? undefined : relayConnectionFor(service, asked);
  const [models] = useQueries({
    queries: [connection].flatMap((known) =>
      known ? [modelAccessOverviewQueryOptions(known.id, known.rpc, undefined)] : [],
    ),
  });
  // The computer gives a new Bot its first ready plan (ADR-0057).
  const picked = autoPickedCodingPlan(models?.data?.codingPlans ?? []);

  const canUseCloud =
    !choice.cloud.locked && ((cloudUsage?.environments.length ?? 0) > 0 || !!onProvisionCloud);
  const enabled =
    !submitting &&
    resolveNewBotCreateDisabledReason({ name, runtime, choice }) === undefined &&
    (runtime === "cloud" ? canUseCloud : computer !== undefined);

  async function submit() {
    if (!enabled) return;
    setSubmitting(true);
    setError(undefined);
    try {
      const target =
        runtime === "cloud"
          ? (cloudUsage?.environments[0]?.environmentId ?? (await onProvisionCloud?.()))
          : computer?.id;
      if (!target) {
        setError("No target computer is available right now.");
        return;
      }
      const request = buildNewBotCreateRequest({ name, avatar, runtime });
      const botId = await onCreate(target, request, runtime === "local" ? chosenBrain : undefined);
      onCreated(target, botId);
    } catch {
      setError("Could not create Bot right now. Check your connection and try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      {asked !== undefined && <LookForAgents service={service} environmentId={asked} />}
      <NewBotForm
        page={page}
        onPage={setPage}
        draft={{
          name,
          avatar,
          onNameChange: setName,
          onSwapAvatar: () => setAvatar((current) => nextBotAvatar(current)),
        }}
        place={{
          runtime,
          computers: own,
          computer,
          choice,
          onComputer(id) {
            // A model belongs to the computer that has it.
            if (id !== computer?.id) setChosenBrain(undefined);
            setSelectedRuntime("local");
            setComputerId(id);
          },
          onCloud: () => setSelectedRuntime("cloud"),
        }}
        models={
          models && {
            overview: models.data,
            failed: models.isError,
            onRetry: () => void models.refetch(),
            brain: chosenBrain ?? (picked && codingPlanTarget(picked.codingPlan)),
            onChange: setChosenBrain,
          }
        }
        submit={{ enabled, pending: submitting, error, onSubmit: () => void submit() }}
        onClose={onClose}
        onUpgrade={onUpgrade}
      />
    </>
  );
}

/** Looks again, so agents installed or signed in since are offered. */
function LookForAgents(props: { readonly service: URL; readonly environmentId: string }) {
  useDiscoveryRefreshOnMount(props.service, props.environmentId);
  return null;
}

function avatarForCount(count: number): BotAvatarModel {
  let avatar: BotAvatarModel = DEFAULT_NEW_BOT_AVATAR;
  for (let i = 0; i < count; i += 1) avatar = nextBotAvatar(avatar);
  return avatar;
}
