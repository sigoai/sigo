import type { BotModelReadiness } from "@sigo/bots/contract";
import {
  codingPlanTarget,
  findCuratedModel,
  getCredentialDisplayName,
  getModelProvider,
  getRecommendedModelId,
  type CliSubscriptionKind,
  type CodingPlanReadiness,
  type ListedModelProviderId,
  type ModelCredentialStatus,
  type ModelCredentialSummary,
  type ModelReadiness,
  type ModelReadinessState,
  type ModelSlotConfig,
  type ModelSlotTarget,
} from "@sigo/model-access/contract";
import {
  READINESS_DOT_CLASSES,
  readinessAction,
  readinessCheckedNote,
  readinessLabel,
  readinessTone,
  type ReadinessTone,
} from "@sigo/model-access/headless";
import { ChevronDown, Plus } from "lucide-react";
import { useEffect, useState } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  cn,
  toast,
} from "../../ui/index.ts";
import { useNow } from "../workbench/use-now.ts";
import { AddProviderDialog, ProviderMarkTile } from "./add-provider/index.ts";
import { useModelAccessMutations, useModelAccessOverview } from "./model-access-api.ts";
import { useCodingPlanSignIn } from "./use-coding-plan-sign-in.ts";
import { useDiscoveryRefreshOnMount } from "./use-discovery-refresh.ts";

const SMALL_ACTION =
  "inline-flex h-6.5 flex-none cursor-pointer items-center rounded-capsule border-0 bg-surface-popover px-3 text-label font-medium text-fg no-underline shadow-rest ring-1 ring-line-hair transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:text-fg-disabled";

const VERIFIED_DATE_FORMATTER = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

type CredentialDisplayStatus = Exclude<ModelCredentialStatus, "unverified">;

function credentialLast4(credential: ModelCredentialSummary): string {
  return credential.keyLast4.trim();
}

function formatVerifiedDate(timestamp: number | null): string | null {
  if (timestamp === null || !Number.isFinite(timestamp)) return null;
  return VERIFIED_DATE_FORMATTER.format(new Date(timestamp));
}

function describeCredentialStatus(credential: ModelCredentialSummary): {
  readonly kind: CredentialDisplayStatus;
  readonly tone: ReadinessTone;
  readonly text: string;
} {
  const last4 = credentialLast4(credential);
  const masked = last4 ? `••••${last4}` : "";

  if (credential.status === "out_of_credit") {
    return {
      kind: "out_of_credit",
      tone: "attention",
      text: masked ? `Out of credit · ${masked}` : "Out of credit",
    };
  }
  if (credential.status === "invalid_key") {
    return {
      kind: "invalid_key",
      tone: "danger",
      text: masked ? `Key rejected · ${masked}` : "Key rejected",
    };
  }
  const verifiedDate = formatVerifiedDate(credential.checkedAt);
  const parts: string[] = [];
  if (masked) parts.push(`API key ${masked}`);
  if (verifiedDate) parts.push(`verified ${verifiedDate}`);
  return {
    kind: "ok",
    tone: "done",
    text: parts.length > 0 ? parts.join(" · ") : "Ready",
  };
}

function codingPlansCheckedAtOf(
  readiness: ModelReadiness | BotModelReadiness | undefined,
  codingPlans: readonly CodingPlanReadiness[],
): number | null {
  if (readiness?.checkedAt !== undefined && readiness.checkedAt !== null) {
    return readiness.checkedAt;
  }
  let latest: number | null = null;
  for (const plan of codingPlans) {
    const checkedAt = plan.readiness.checkedAt;
    if (checkedAt !== null && (latest === null || checkedAt > latest)) {
      latest = checkedAt;
    }
  }
  return latest;
}

function ReadinessDot({ state }: { readonly state: ModelReadinessState }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "box-border size-1.75 flex-none rounded-capsule",
        READINESS_DOT_CLASSES[readinessTone(state)],
      )}
    />
  );
}

function ReadinessNote({ readiness }: { readonly readiness: ModelReadiness | BotModelReadiness }) {
  return (
    <span
      data-slot="model-readiness"
      data-state={readiness.state}
      className="flex items-center gap-1.25 text-label text-fg-muted"
    >
      <ReadinessDot state={readiness.state} />
      {readinessLabel(readiness)}
    </span>
  );
}

function RadioMark({ on }: { readonly on: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "box-border grid size-4 flex-none place-items-center rounded-capsule ring-[0.09375rem] ring-inset",
        on ? "ring-accent" : "ring-line-control",
      )}
    >
      {on && <span className="size-2 rounded-capsule bg-accent" />}
    </span>
  );
}

function CodingPlanRow({
  plan,
  selected,
  first,
  disabled,
  onSelect,
  onSignIn,
  signingIn,
}: {
  readonly plan: CodingPlanReadiness;
  readonly selected: boolean;
  readonly first: boolean;
  readonly disabled: boolean;
  readonly onSelect: () => void;
  readonly onSignIn: () => void;
  /** A sign-in terminal is being opened; a second click would open another. */
  readonly signingIn: boolean;
}) {
  const fix = plan.readiness.fix;
  const action = readinessAction(fix);
  return (
    <div
      data-slot="coding-plan-row"
      data-coding-plan={plan.codingPlan}
      className={cn(
        "flex min-h-13 items-center gap-2.5 px-3 py-2 text-body",
        !first && "border-t border-line-hair",
      )}
    >
      <button
        type="button"
        role="radio"
        aria-checked={selected}
        aria-label={plan.displayName}
        disabled={disabled}
        onClick={onSelect}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 border-0 bg-transparent p-0 text-left text-fg outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        <RadioMark on={selected} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="leading-4.5 font-medium">{plan.displayName}</span>
          <ReadinessNote readiness={plan.readiness} />
        </span>
      </button>
      {fix?.kind === "install" && action && (
        <a href={fix.guideUrl} target="_blank" rel="noreferrer" className={SMALL_ACTION}>
          {action}
        </a>
      )}
      {fix?.kind === "sign_in" && action && (
        <button type="button" className={SMALL_ACTION} disabled={signingIn} onClick={onSignIn}>
          {action}
        </button>
      )}
    </div>
  );
}

function CredentialRow({
  credential,
  selected,
  activeModelId,
  first,
  disabled,
  onSelect,
  onSelectModel,
  onReplace,
}: {
  readonly credential: ModelCredentialSummary;
  readonly selected: boolean;
  readonly activeModelId: string;
  readonly first: boolean;
  readonly disabled: boolean;
  readonly onSelect: () => void;
  readonly onSelectModel: (modelId: string) => void;
  readonly onReplace: () => void;
}) {
  const displayName = getCredentialDisplayName(credential);
  const status = describeCredentialStatus(credential);
  const providerDef = getModelProvider(credential.provider);
  const curatedModels = providerDef.models;
  const activeCurated = findCuratedModel(credential.provider, activeModelId);
  const activeModelLabel = activeCurated?.displayName ?? activeModelId;
  const showPicker = selected && status.kind === "ok" && curatedModels.length > 0;

  return (
    <div
      data-slot="saved-credential-row"
      data-credential-id={credential.id}
      data-provider-id={credential.provider}
      className={cn(!first && "border-t border-line-hair")}
    >
      <div className="flex min-h-13 items-center gap-2.5 px-3 py-2 text-body">
        <button
          type="button"
          role="radio"
          aria-checked={selected}
          aria-label={displayName}
          disabled={disabled}
          onClick={onSelect}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 border-0 bg-transparent p-0 text-left text-fg outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          <RadioMark on={selected} />
          <ProviderMarkTile
            markId={credential.provider}
            label={displayName}
            size="sm"
            decorative
            className="size-6"
          />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate leading-4.5 font-medium">{displayName}</span>
            <span
              data-slot="credential-status"
              data-status={status.kind}
              className="flex min-w-0 items-center gap-1.25 text-label text-fg-muted"
            >
              <span
                aria-hidden="true"
                className={cn(
                  "box-border size-1.75 flex-none rounded-capsule",
                  READINESS_DOT_CLASSES[status.tone],
                )}
              />
              <span className="truncate">{status.text}</span>
            </span>
          </span>
        </button>
        {status.kind === "invalid_key" && (
          <button type="button" className={SMALL_ACTION} onClick={onReplace}>
            Replace key
          </button>
        )}
        {status.kind === "out_of_credit" && providerDef.usageUrl && (
          <a href={providerDef.usageUrl} target="_blank" rel="noreferrer" className={SMALL_ACTION}>
            Add credit
          </a>
        )}
      </div>

      {showPicker && (
        <div
          data-slot="bot-model-picker-row"
          className="flex items-center gap-2 pt-0 pr-3 pb-2.5 pl-9.5"
        >
          <span className="text-label text-fg-muted">Model</span>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={`Model: ${activeModelLabel}`}
                data-slot="bot-model-picker"
                disabled={disabled}
                className="flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-inner border-0 bg-surface-popover pr-2 pl-2.5 text-left text-label text-fg shadow-rest ring-1 ring-line-hair transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:opacity-60"
              >
                <span className="min-w-0 flex-1 truncate font-medium">{activeModelLabel}</span>
                <ChevronDown aria-hidden="true" className="size-2.5 flex-none text-fg-subtle" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuRadioGroup value={activeModelId} onValueChange={onSelectModel}>
                {curatedModels.map((model) => (
                  <DropdownMenuRadioItem
                    key={model.id}
                    value={model.id}
                    data-slot="bot-model-picker-option"
                    data-model-id={model.id}
                  >
                    <span className="flex flex-col">
                      <span className="font-medium">
                        {model.displayName}
                        {model.recommended ? " · Recommended" : ""}
                      </span>
                      <span className="text-caption text-fg-muted">
                        {Math.round(model.contextWindow / 1000)}k context
                        {model.priceSummary ? ` · ${model.priceSummary}` : ""}
                      </span>
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
    </div>
  );
}

export interface BotModelSettingsSurfaceProps {
  readonly computerLabel: string;
  readonly codingPlans: readonly CodingPlanReadiness[];
  readonly credentials: readonly ModelCredentialSummary[];
  readonly botModels?: readonly ModelSlotConfig[] | undefined;
  readonly brain?: ModelSlotTarget | undefined;
  readonly readiness?: ModelReadiness | BotModelReadiness | undefined;
  readonly now: number;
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
  now,
  updating = false,
  signingIn = false,
  onSelectCodingPlan,
  onSignInCodingPlan,
  onSelectCredential,
  onSelectCredentialModel,
  onReplaceCredential,
  onOpenAddProvider,
}: BotModelSettingsSurfaceProps) {
  const checkedAt = codingPlansCheckedAtOf(readiness, codingPlans);

  return (
    <section data-slot="bot-model-settings" aria-label="Bot model" className="flex flex-col gap-2">
      <h3 className="m-0 px-1 text-body font-bold text-fg">Bot model</h3>

      {readiness?.state === "no_model" && (
        <p
          data-slot="bot-model-no-model-lead"
          className="m-0 px-1 text-label leading-4.25 text-fg-muted"
        >
          Nothing on {computerLabel} can answer yet. Sign in to a coding plan, or add a provider
          with your API key.
        </p>
      )}

      <div
        role="radiogroup"
        aria-label="Bot model"
        className="overflow-hidden rounded-card bg-fill-regular"
      >
        <p className="m-0 px-3 pt-2 pb-0.5 text-caption font-semibold text-fg-muted">
          Coding plans
        </p>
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

        <p className="m-0 border-t border-line-hair px-3 pt-2.5 pb-0.5 text-caption font-semibold text-fg-muted">
          API keys
        </p>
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
              first={index === 0}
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
          className="flex min-h-10 w-full cursor-pointer items-center gap-2.5 border-0 border-t border-line-hair bg-transparent px-3 text-left text-body font-medium text-accent transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-inset"
        >
          <Plus aria-hidden="true" className="size-3.5 flex-none" />
          Add provider
        </button>
      </div>

      <p data-slot="bot-model-footnote" className="m-0 px-1 text-label leading-4.25 text-fg-subtle">
        Coding plans checked on {computerLabel} {readinessCheckedNote(checkedAt, now)}. API keys
        stay on that computer. Routines use the same model.
      </p>
    </section>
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
  const now = useNow();
  const overviewQuery = useModelAccessOverview(environmentId, botId);
  const { updateSlots } = useModelAccessMutations(environmentId);
  const [addProviderLaunch, setAddProviderLaunch] = useState<{
    readonly initialStep?: "list" | "connect" | "manage" | "replace" | undefined;
    readonly initialProviderId?: ListedModelProviderId | undefined;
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
      <section aria-label="Bot model" className="flex flex-col gap-2">
        <h3 className="m-0 px-1 text-body font-bold text-fg">Bot model</h3>
        <div className="rounded-card bg-fill-regular px-3 py-2.5 text-label text-fg-subtle">
          {overviewQuery.isError ? "Could not load the Bot model." : "Loading the Bot model…"}
        </div>
      </section>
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
    if (credential.provider === "custom") {
      setAddProviderLaunch({ initialStep: "list" });
      return;
    }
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
        now={now}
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
