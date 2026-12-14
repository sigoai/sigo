import type { BotModelReadiness } from "@sigo/bots/contract";
import {
  findCuratedModel,
  getCredentialDisplayName,
  getModelProvider,
  type CodingPlanReadiness,
  type ModelCredentialSummary,
  type ModelReadiness,
  type ModelReadinessState,
} from "@sigo/model-access/contract";
import {
  READINESS_DOT_CLASSES,
  describeBotModelCredentialStatus,
  readinessAction,
  readinessLabel,
  readinessTone,
} from "@sigo/model-access/headless";
import { Check, ChevronDown } from "lucide-react";

import {
  AgentMark,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  INSET_GROUP_DIVIDER_CLASS,
  cn,
} from "../../ui/index.ts";
import { ProviderMarkTile } from "./add-provider/index.ts";
import {
  BOT_SETTINGS_FIX_ACTION_CLASS,
  BOT_SETTINGS_ROW_CLASS,
  BotSettingsRowText,
} from "./bot-settings-section.tsx";

export const MARK_BOX = "grid h-4.5 w-4 flex-none place-items-center text-fg";

const RADIO_BUTTON =
  "flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 border-0 bg-transparent p-0 text-left text-fg outline-none focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default";

function ReadinessDot({ state }: { state: ModelReadinessState }) {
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

/** The row's second line: its kind when ready, otherwise the readiness dot and label (decision 0122). */
function ReadinessSub({
  readiness,
  readyText,
}: {
  readiness: ModelReadiness | BotModelReadiness;
  readyText: string;
}) {
  const ready = readiness.state === "ready";
  return (
    <span
      data-slot="model-readiness"
      data-state={readiness.state}
      className="flex min-w-0 items-center gap-1.25"
    >
      {!ready && <ReadinessDot state={readiness.state} />}
      <span className="truncate">{ready ? readyText : readinessLabel(readiness)}</span>
    </span>
  );
}

function SelectedCheck({ on }: { on: boolean }) {
  return on ? <Check aria-hidden="true" className="size-3.5 flex-none text-accent" /> : null;
}

export function CodingPlanRow({
  plan,
  selected,
  first,
  disabled,
  onSelect,
  onSignIn,
  signingIn,
}: {
  plan: CodingPlanReadiness;
  selected: boolean;
  first: boolean;
  disabled: boolean;
  onSelect: () => void;
  onSignIn: () => void;
  /** A sign-in terminal is being opened; a second click would open another. */
  signingIn: boolean;
}) {
  const fix = plan.readiness.fix;
  const action = readinessAction(fix);
  return (
    <div
      data-slot="coding-plan-row"
      data-coding-plan={plan.codingPlan}
      className={cn(BOT_SETTINGS_ROW_CLASS, !first && INSET_GROUP_DIVIDER_CLASS)}
    >
      <button
        type="button"
        role="radio"
        aria-checked={selected}
        aria-label={plan.displayName}
        disabled={disabled}
        onClick={onSelect}
        className={RADIO_BUTTON}
      >
        <span className={MARK_BOX}>
          <AgentMark agent={plan.codingPlan} />
        </span>
        <BotSettingsRowText
          title={plan.displayName}
          sub={<ReadinessSub readiness={plan.readiness} readyText="Coding plan" />}
        />
      </button>
      {fix?.kind === "install" && action && (
        <a
          href={fix.guideUrl}
          target="_blank"
          rel="noreferrer"
          className={BOT_SETTINGS_FIX_ACTION_CLASS}
        >
          {action}
        </a>
      )}
      {fix?.kind === "sign_in" && action && (
        <button
          type="button"
          className={BOT_SETTINGS_FIX_ACTION_CLASS}
          disabled={signingIn}
          onClick={onSignIn}
        >
          {action}
        </button>
      )}
      <SelectedCheck on={selected} />
    </div>
  );
}

export function CredentialRow({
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
  const status = describeBotModelCredentialStatus(credential);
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
      className={cn(!first && INSET_GROUP_DIVIDER_CLASS)}
    >
      <div className={BOT_SETTINGS_ROW_CLASS}>
        <button
          type="button"
          role="radio"
          aria-checked={selected}
          aria-label={displayName}
          disabled={disabled}
          onClick={onSelect}
          className={RADIO_BUTTON}
        >
          <ProviderMarkTile
            markId={credential.provider}
            label={displayName}
            size="sm"
            decorative
            className="size-4"
          />
          <BotSettingsRowText
            title={displayName}
            sub={
              <span
                data-slot="credential-status"
                data-status={status.kind}
                className="flex min-w-0 items-center gap-1.25"
              >
                {status.kind !== "ok" && (
                  <span
                    aria-hidden="true"
                    className={cn(
                      "box-border size-1.75 flex-none rounded-capsule",
                      READINESS_DOT_CLASSES[status.tone],
                    )}
                  />
                )}
                <span className="truncate">{status.text}</span>
              </span>
            }
          />
        </button>
        {status.kind === "invalid_key" && (
          <button type="button" className={BOT_SETTINGS_FIX_ACTION_CLASS} onClick={onReplace}>
            Replace key
          </button>
        )}
        {status.kind === "out_of_credit" && providerDef.usageUrl && (
          <a
            href={providerDef.usageUrl}
            target="_blank"
            rel="noreferrer"
            className={BOT_SETTINGS_FIX_ACTION_CLASS}
          >
            Add credit
          </a>
        )}
        <SelectedCheck on={selected} />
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
