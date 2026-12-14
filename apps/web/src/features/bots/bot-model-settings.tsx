import type { BotModelReadiness } from "@sigo/bots/contract";
import {
  codingPlanTarget,
  getRecommendedModelId,
  type ByokProviderId,
  type CliSubscriptionKind,
  type CodingPlanReadiness,
  type ModelCredentialSummary,
  type ModelReadiness,
  type ModelSlotConfig,
  type ModelSlotTarget,
} from "@sigo/model-access/contract";
import { Plus } from "lucide-react";
import { useEffect, useState } from "react";

import { INSET_GROUP_CLASS, INSET_GROUP_DIVIDER_CLASS, cn, toast } from "../../ui/index.ts";
import { AddProviderDialog } from "./add-provider/index.ts";
import { CodingPlanRow, CredentialRow, MARK_BOX } from "./bot-model-rows.tsx";
import {
  BOT_SETTINGS_FIX_ACTION_CLASS,
  BOT_SETTINGS_ROW_BUTTON_CLASS,
  BOT_SETTINGS_ROW_CLASS,
  BotSettingsSection,
} from "./bot-settings-section.tsx";
import { useModelAccessMutations, useModelAccessOverview } from "./model-access-api.ts";
import { useCodingPlanSignIn } from "./use-coding-plan-sign-in.ts";
import { useDiscoveryRefreshOnMount } from "./use-discovery-refresh.ts";

export interface BotModelSettingsSurfaceProps {
  readonly computerLabel: string;
  readonly codingPlans: readonly CodingPlanReadiness[];
  readonly credentials: readonly ModelCredentialSummary[];
  readonly botModels?: readonly ModelSlotConfig[] | undefined;
  readonly brain?: ModelSlotTarget | undefined;
  readonly readiness?: ModelReadiness | BotModelReadiness | undefined;
  readonly updating?: boolean | undefined;
  readonly signingIn?: boolean | undefined;
  readonly onSelectCodingPlan: (codingPlan: CliSubscriptionKind) => void;
  readonly onSignInCodingPlan: (codingPlan: CliSubscriptionKind) => void;
  readonly onSelectCredential: (credential: ModelCredentialSummary) => void;
  readonly onSelectCredentialModel: (credential: ModelCredentialSummary, modelId: string) => void;
  readonly onReplaceCredential: (credential: ModelCredentialSummary) => void;
  readonly onOpenAddProvider: () => void;
}

/**
 * Pure presentation surface of the `Bot model` section (`DeskBotChat` `panel=settings`,
 * ADR-0070, Decision 0132). Rendered inside `BotModelSettingsSection` and in the Gallery.
 */
export function BotModelSettingsSurface({
  computerLabel,
  codingPlans,
  credentials,
  botModels,
  brain,
  readiness,
  updating = false,
  signingIn = false,
  onSelectCodingPlan,
  onSignInCodingPlan,
  onSelectCredential,
  onSelectCredentialModel,
  onReplaceCredential,
  onOpenAddProvider,
}: BotModelSettingsSurfaceProps) {
  return (
    <BotSettingsSection
      label="Bot model"
      data-slot="bot-model-settings"
      description={
        readiness?.state === "no_model"
          ? `Nothing on ${computerLabel} can answer yet. Sign in to a coding plan or add a provider.`
          : undefined
      }
    >
      <div role="radiogroup" aria-label="Bot model" className={INSET_GROUP_CLASS}>
        {codingPlans.map((plan, index) => (
          <CodingPlanRow
            key={plan.codingPlan}
            plan={plan}
            first={index === 0}
            selected={brain?.mode === "subscription_cli" && brain.cliKind === plan.codingPlan}
            disabled={updating}
            onSelect={() => onSelectCodingPlan(plan.codingPlan)}
            onSignIn={() => onSignInCodingPlan(plan.codingPlan)}
            signingIn={signingIn}
          />
        ))}

        {credentials.map((credential, index) => {
          const selected = brain?.credentialId === credential.id;
          const fallbackSlotModelId = botModels?.find(
            (slot) => slot.brain.credentialId === credential.id && slot.brain.modelId.trim(),
          )?.brain.modelId;
          const activeModelId =
            (selected ? brain?.modelId : undefined) ||
            getRecommendedModelId(credential.provider) ||
            fallbackSlotModelId ||
            "";
          return (
            <CredentialRow
              key={credential.id}
              credential={credential}
              first={codingPlans.length === 0 && index === 0}
              selected={selected}
              activeModelId={activeModelId}
              disabled={updating}
              onSelect={() => onSelectCredential(credential)}
              onSelectModel={(modelId) => onSelectCredentialModel(credential, modelId)}
              onReplace={() => onReplaceCredential(credential)}
            />
          );
        })}

        <button
          type="button"
          data-slot="add-provider-row-button"
          onClick={onOpenAddProvider}
          className={cn(
            BOT_SETTINGS_ROW_BUTTON_CLASS,
            "text-fg-muted",
            codingPlans.length + credentials.length > 0 && INSET_GROUP_DIVIDER_CLASS,
          )}
        >
          <span className={MARK_BOX}>
            <Plus aria-hidden="true" className="size-3.5" />
          </span>
          Add provider…
        </button>
      </div>

      <p data-slot="bot-model-footnote" className="m-0 px-1 text-label leading-4.25 text-fg-subtle">
        Routines use the same model.
      </p>
    </BotSettingsSection>
  );
}

/**
 * `Bot model` section of Bot settings (`DeskBotChat` `panel=settings`, ADR-0057, ADR-0070,
 * Decision 0132): one unified radio list of coding plans and connected API keys on the Bot's
 * computer, an inline curated model picker under the selected API key, and an `Add provider` row
 * opening the shared connect flow.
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
      <BotSettingsSection label="Bot model">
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

  function selectCodingPlan(codingPlan: CliSubscriptionKind) {
    updateSlots.mutate(
      {
        botId,
        brain: codingPlanTarget(codingPlan),
      },
      { onError: () => toast.error("Could not change the Bot model.") },
    );
  }

  function selectCredentialModel(credential: ModelCredentialSummary, modelId: string) {
    updateSlots.mutate(
      {
        botId,
        brain: {
          mode: credential.mode,
          provider: credential.provider,
          modelId,
          credentialId: credential.id,
        },
      },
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
    selectCredentialModel(credential, modelId);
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
        credentials={overview.credentials}
        botModels={overview.botModels}
        brain={brain}
        readiness={readiness}
        updating={updateSlots.isPending}
        signingIn={signIn.pending}
        onSelectCodingPlan={selectCodingPlan}
        onSignInCodingPlan={(codingPlan) => signIn.start(codingPlan)}
        onSelectCredential={selectCredential}
        onSelectCredentialModel={selectCredentialModel}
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
