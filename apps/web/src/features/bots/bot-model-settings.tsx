import type { BotModelReadiness } from "@sigo/bots/contract";
import {
  codingPlanTarget,
  getRecommendedModelId,
  type ByokProviderId,
  type CliSubscriptionKind,
  type CodingPlanChoices,
  type CodingPlanReadiness,
  type ModelCredentialSummary,
  type ModelReadiness,
  type ModelSlotTarget,
} from "@sigo/model-access/contract";
import { useEffect, useState } from "react";

import { INSET_GROUP_CLASS, cn, toast } from "../../ui/index.ts";
import { AddProviderDialog } from "./add-provider/index.ts";
import { ModelValueMenuRow, ProviderRow, type BotModelProvider } from "./bot-model-rows.tsx";
import { botModelValueRows, withEffort, withModel } from "./bot-model-values.ts";
import {
  BOT_SETTINGS_FIX_ACTION_CLASS,
  BOT_SETTINGS_ROW_CLASS,
  BotSettingsSection,
} from "./bot-settings-section.tsx";
import { useModelAccessMutations, useModelAccessOverview } from "./model-access-api.ts";
import { useCodingPlanSignIn } from "./use-coding-plan-sign-in.ts";
import { useDiscoveryRefreshOnMount } from "./use-discovery-refresh.ts";

export interface BotModelSettingsSurfaceProps {
  readonly computerLabel: string;
  readonly codingPlans: readonly CodingPlanReadiness[];
  readonly codingPlanChoices?: readonly CodingPlanChoices[] | undefined;
  readonly credentials: readonly ModelCredentialSummary[];
  readonly brain?: ModelSlotTarget | undefined;
  readonly readiness?: ModelReadiness | BotModelReadiness | undefined;
  readonly updating?: boolean | undefined;
  readonly signingIn?: boolean | undefined;
  readonly onSelectCodingPlan: (codingPlan: CliSubscriptionKind) => void;
  readonly onSignInCodingPlan: (codingPlan: CliSubscriptionKind) => void;
  readonly onSelectCredential: (credential: ModelCredentialSummary) => void;
  /** A new Model or Thinking value for the chosen provider. */
  readonly onChangeBrain: (brain: ModelSlotTarget) => void;
  readonly onReplaceCredential: (credential: ModelCredentialSummary) => void;
  readonly onOpenAddProvider: () => void;
}

/**
 * Pure presentation surface of the `Model` section (`DeskBotChat` `panel=settings`, ADR-0070,
 * decision 0137): Provider, Model and Thinking value rows. Rendered inside
 * `BotModelSettingsSection` and in the Gallery.
 */
export function BotModelSettingsSurface({
  computerLabel,
  codingPlans,
  codingPlanChoices,
  credentials,
  brain,
  readiness,
  updating = false,
  signingIn = false,
  onSelectCodingPlan,
  onSignInCodingPlan,
  onSelectCredential,
  onChangeBrain,
  onReplaceCredential,
  onOpenAddProvider,
}: BotModelSettingsSurfaceProps) {
  const plan =
    brain?.mode === "subscription_cli"
      ? codingPlans.find((item) => item.codingPlan === brain.cliKind)
      : undefined;
  const credential =
    brain && brain.mode !== "subscription_cli"
      ? credentials.find((item) => item.id === brain.credentialId)
      : undefined;
  const provider: BotModelProvider = plan
    ? { kind: "plan", plan }
    : credential
      ? { kind: "key", credential }
      : undefined;
  const choices = codingPlanChoices?.find((item) => item.codingPlan === plan?.codingPlan);
  const rows = botModelValueRows({
    brain,
    plan,
    credential,
    choices,
    // A reached limit still lets the owner pick what runs once it resets (DeskBotChat `canTune`).
    ready: readiness?.state === "ready" || readiness?.state === "limit_reached",
  });

  return (
    <BotSettingsSection
      label="Model"
      data-slot="bot-model-settings"
      description={
        readiness?.state === "no_model"
          ? `Nothing on ${computerLabel} can answer yet. Choose a provider: sign in to a coding plan or add an API key.`
          : undefined
      }
    >
      <div className={INSET_GROUP_CLASS}>
        <ProviderRow
          provider={provider}
          codingPlans={codingPlans}
          credentials={credentials}
          computerLabel={computerLabel}
          disabled={updating}
          signingIn={signingIn}
          onSelectCodingPlan={(item) => onSelectCodingPlan(item.codingPlan)}
          onSelectCredential={onSelectCredential}
          onSignIn={(item) => onSignInCodingPlan(item.codingPlan)}
          onReplaceCredential={onReplaceCredential}
          onOpenAddProvider={onOpenAddProvider}
        />
        <ModelValueMenuRow
          title="Model"
          slot="bot-model-picker"
          row={rows.model}
          disabled={updating}
          onChange={(modelId) => brain && onChangeBrain(withModel(brain, modelId, choices))}
        />
        <ModelValueMenuRow
          title="Thinking"
          slot="bot-thinking-picker"
          row={rows.thinking}
          disabled={updating}
          onChange={(effort) => brain && onChangeBrain(withEffort(brain, effort))}
        />
      </div>

      <p data-slot="bot-model-footnote" className="m-0 px-1 text-label leading-4.25 text-fg-subtle">
        Routines use the same model.
      </p>
    </BotSettingsSection>
  );
}

/**
 * `Model` section of Bot settings (`DeskBotChat` `panel=settings`, ADR-0057, ADR-0070, decision
 * 0137): the Bot's provider among the coding plans and API keys on its computer, with `Add provider`
 * opening the shared connect flow, then its Model and Thinking.
 */
export function BotModelSettingsSection({
  environmentId,
  botId,
  botName,
  computerLabel,
  modelReadiness,
}: {
  readonly environmentId: string;
  readonly botId: string;
  /** Bot name shown in the `Add provider` connected confirmation step. */
  readonly botName?: string | undefined;
  /** How sentences name the Bot's computer, for example `this computer`. */
  readonly computerLabel: string;
  /** Model readiness pushed on the Bot stream; newer than the overview when present. */
  readonly modelReadiness?: BotModelReadiness | undefined;
}) {
  const overviewQuery = useModelAccessOverview(environmentId, botId);
  const { updateSlots } = useModelAccessMutations(environmentId);
  const [addProviderLaunch, setAddProviderLaunch] = useState<{
    readonly initialStep?: "list" | "connect" | "manage" | "replace" | undefined;
    readonly initialProviderId?: ByokProviderId | undefined;
    readonly initialCredentialId?: string | undefined;
  } | null>(null);

  const signIn = useCodingPlanSignIn(environmentId);

  useDiscoveryRefreshOnMount(environmentId);

  // A readiness push means its inputs changed; refetch the per-plan rows too.
  const { refetch } = overviewQuery;
  const pushedFingerprint = modelReadiness ? JSON.stringify(modelReadiness) : "";
  useEffect(() => {
    if (pushedFingerprint) void refetch();
  }, [pushedFingerprint, refetch]);

  const overview = overviewQuery.data;
  if (!overview) {
    return (
      <BotSettingsSection label="Model">
        <div
          {...(overviewQuery.isError && { role: "alert" })}
          className={cn(
            INSET_GROUP_CLASS,
            BOT_SETTINGS_ROW_CLASS,
            "justify-between text-fg-subtle",
          )}
        >
          <span>
            {overviewQuery.isError ? "Could not load the Bot model." : "Loading the Bot model…"}
          </span>
          {overviewQuery.isError && (
            <button
              type="button"
              onClick={() => void overviewQuery.refetch()}
              className={BOT_SETTINGS_FIX_ACTION_CLASS}
            >
              Try again
            </button>
          )}
        </div>
      </BotSettingsSection>
    );
  }

  const brain = overview.botModel?.brain;
  const readiness = modelReadiness ?? overview.readiness;

  function changeBrain(next: ModelSlotTarget) {
    updateSlots.mutate(
      { botId, brain: next },
      { onError: () => toast.error("Could not change the Bot model.") },
    );
  }

  function selectCredential(credential: ModelCredentialSummary) {
    const fallbackSlotModelId = overview?.botModels?.find(
      (slot) => slot.brain.credentialId === credential.id && slot.brain.modelId.trim(),
    )?.brain.modelId;
    const modelId =
      (brain?.credentialId === credential.id ? brain.modelId : undefined) ||
      getRecommendedModelId(credential.provider) ||
      fallbackSlotModelId ||
      "";
    if (!modelId) {
      setAddProviderLaunch({ initialStep: "list" });
      return;
    }
    changeBrain({
      mode: credential.mode,
      provider: credential.provider,
      modelId,
      credentialId: credential.id,
    });
  }

  function openReplaceCredential(credential: ModelCredentialSummary) {
    setAddProviderLaunch({
      initialStep: "replace",
      initialProviderId: credential.provider,
      initialCredentialId: credential.id,
    });
  }

  const knownBots = botName ? [{ id: botId, name: botName }] : undefined;

  return (
    <>
      <BotModelSettingsSurface
        computerLabel={computerLabel}
        codingPlans={overview.codingPlans}
        codingPlanChoices={overview.codingPlanChoices}
        credentials={overview.credentials}
        brain={brain}
        readiness={readiness}
        updating={updateSlots.isPending}
        signingIn={signIn.pending}
        onSelectCodingPlan={(codingPlan) => changeBrain(codingPlanTarget(codingPlan))}
        onSignInCodingPlan={(codingPlan) => signIn.start(codingPlan)}
        onSelectCredential={selectCredential}
        onChangeBrain={changeBrain}
        onReplaceCredential={openReplaceCredential}
        onOpenAddProvider={() => setAddProviderLaunch({ initialStep: "list" })}
      />

      <AddProviderDialog
        open={addProviderLaunch !== null}
        onOpenChange={(next) => {
          if (!next) setAddProviderLaunch(null);
        }}
        environmentId={environmentId}
        computerName={computerLabel}
        botId={botId}
        botName={botName}
        codingPlans={overview.codingPlans}
        credentials={overview.credentials}
        bots={knownBots}
        botModels={overview.botModels}
        initialStep={addProviderLaunch?.initialStep}
        initialProviderId={addProviderLaunch?.initialProviderId}
        initialCredentialId={addProviderLaunch?.initialCredentialId}
      />
    </>
  );
}
