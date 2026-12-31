import type { BotModelReadiness } from "@sigo/bots/contract";
import type {
  CliSubscriptionKind,
  CodingPlanChoices,
  CodingPlanReadiness,
  ModelCredentialSummary,
  ModelReadiness,
  ModelSlotTarget,
} from "@sigo/model-access/contract";
import { botModelValueRows, withEffort, withModel } from "@sigo/model-access/headless";

import { cn } from "../../ui/index.ts";
import { AddProviderDialog } from "./add-provider/index.ts";
import { BotHomePage } from "./bot-home-card.tsx";
import { BOT_HOME_TITLES } from "./bot-home-view.ts";
import { ModelValueMenuRow, ProviderRow, type BotModelProvider } from "./bot-model-rows.tsx";
import {
  BOT_SETTINGS_FIX_ACTION_CLASS,
  BOT_SETTINGS_ROW_CLASS,
  BotSettingsSection,
} from "./bot-settings-section.tsx";
import type { BotModel } from "./use-bot-model.ts";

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
 * The rows of the Model page (DeskBotMaterials `view=model`, ADR-0070, decisions 0137 and 0225): the
 * provider, its model and how long it thinks. Rendered inside `BotModelPage` and in the Gallery.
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
      quiet
      lined
      data-slot="bot-model-settings"
      description={
        readiness?.state === "no_model"
          ? `Nothing on ${computerLabel} can answer yet. Choose a provider: sign in to a coding plan or add an API key.`
          : undefined
      }
    >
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
    </BotSettingsSection>
  );
}

/** The Model page: everything that can answer for a Bot, for the rare time that the menu of `Model` is not enough. */
export function BotModelPage({
  model,
  computerLabel,
  onBack,
}: {
  readonly model: BotModel;
  /** How sentences name the Bot's computer, for example `this computer`. */
  readonly computerLabel: string;
  readonly onBack: () => void;
}) {
  const { overview, isError } = model;
  return (
    <BotHomePage title={BOT_HOME_TITLES.model} to={BOT_HOME_TITLES.settings} onBack={onBack}>
      {overview ? (
        <BotModelSettingsSurface
          computerLabel={computerLabel}
          codingPlans={overview.codingPlans}
          codingPlanChoices={overview.codingPlanChoices}
          credentials={overview.credentials}
          brain={model.brain}
          readiness={model.readiness}
          updating={model.updating}
          signingIn={model.signingIn}
          onSelectCodingPlan={model.selectPlan}
          onSignInCodingPlan={model.signIn}
          onSelectCredential={model.selectCredential}
          onChangeBrain={model.change}
          onReplaceCredential={model.replaceCredential}
          onOpenAddProvider={model.openAddProvider}
        />
      ) : (
        <div
          {...(isError && { role: "alert" })}
          className={cn(BOT_SETTINGS_ROW_CLASS, "justify-between text-fg-subtle")}
        >
          <span>{isError ? "Could not load the models." : "Loading\u2026"}</span>
          {isError && (
            <button
              type="button"
              onClick={() => void model.refetch()}
              className={BOT_SETTINGS_FIX_ACTION_CLASS}
            >
              Try again
            </button>
          )}
        </div>
      )}
    </BotHomePage>
  );
}

/** Add provider and Replace key for the model of one Bot. */
export function BotModelDialog({
  environmentId,
  botId,
  botName,
  computerLabel,
  model,
}: {
  readonly environmentId: string;
  readonly botId: string;
  readonly botName: string;
  readonly computerLabel: string;
  readonly model: BotModel;
}) {
  const { overview, addProvider } = model;
  if (!overview) return null;
  return (
    <AddProviderDialog
      open={addProvider !== undefined}
      onOpenChange={(open) => {
        if (!open) model.closeAddProvider();
      }}
      environmentId={environmentId}
      computerName={computerLabel}
      botId={botId}
      botName={botName}
      codingPlans={overview.codingPlans}
      credentials={overview.credentials}
      bots={[{ id: botId, name: botName }]}
      botModels={overview.botModels}
      {...addProvider}
    />
  );
}
