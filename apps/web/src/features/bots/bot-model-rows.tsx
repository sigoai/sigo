import {
  getCredentialDisplayName,
  getModelProvider,
  type CodingPlanReadiness,
  type ModelCredentialSummary,
} from "@sigo/model-access/contract";
import {
  READINESS_DOT_CLASSES,
  describeBotModelCredentialStatus,
  readinessAction,
  readinessLabel,
  readinessTone,
  type ReadinessTone,
} from "@sigo/model-access/headless";
import { ChevronsUpDown, Plus } from "lucide-react";
import type { ReactNode } from "react";

import {
  AgentMark,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  cn,
} from "../../ui/index.ts";
import { ProviderMarkTile } from "./add-provider/index.ts";
import type { ModelValueRow } from "./bot-model-values.ts";
import {
  BOT_SETTINGS_FIX_ACTION_CLASS,
  BOT_SETTINGS_ROW_CLASS,
  BOT_SETTINGS_VALUE_MENU_CLASS,
  BotSettingsRowText,
} from "./bot-settings-section.tsx";

const MARK_BOX = "grid h-4.5 w-4 flex-none place-items-center text-fg";
const CHEVRON = <ChevronsUpDown aria-hidden="true" className="size-3 flex-none text-fg-subtle" />;

/** The Bot's provider: a coding plan, an API key or custom endpoint, or none yet. */
export type BotModelProvider =
  | { readonly kind: "plan"; readonly plan: CodingPlanReadiness }
  | { readonly kind: "key"; readonly credential: ModelCredentialSummary }
  | undefined;

function ReadinessLine({
  tone,
  text,
  state,
}: {
  readonly tone: ReadinessTone;
  readonly text: string;
  readonly state: string;
}) {
  return (
    <span
      data-slot="model-readiness"
      data-state={state}
      className="flex min-w-0 items-start gap-1.25"
    >
      <span
        aria-hidden="true"
        className={cn(
          "mt-1.25 box-border size-1.75 flex-none rounded-capsule",
          READINESS_DOT_CLASSES[tone],
        )}
      />
      {/* It says what is wrong, so it goes on in a second line instead of being cut. */}
      <span className="min-w-0">{text}</span>
    </span>
  );
}

function planLine(plan: CodingPlanReadiness, computerLabel: string) {
  const { readiness } = plan;
  const text =
    readiness.state === "ready"
      ? "Coding plan · Ready"
      : readiness.state === "not_found"
        ? `Not found on ${computerLabel}`
        : readinessLabel(readiness);
  return { tone: readinessTone(readiness.state), text, state: readiness.state };
}

function keyLine(credential: ModelCredentialSummary) {
  const status = describeBotModelCredentialStatus(credential);
  const last4 = credential.keyLast4.trim();
  const text =
    status.kind === "ok" ? `${last4 ? `API key ••••${last4} · ` : ""}Ready` : status.text;
  return { tone: status.tone, text, state: status.kind };
}

function ProviderMark({ provider }: { readonly provider: NonNullable<BotModelProvider> }) {
  return (
    <span className={MARK_BOX}>
      {provider.kind === "plan" ? (
        <AgentMark agent={provider.plan.codingPlan} aria-hidden="true" />
      ) : (
        <ProviderMarkTile
          markId={provider.credential.provider}
          label={getCredentialDisplayName(provider.credential)}
          size="sm"
          decorative
          className="size-4"
        />
      )}
    </span>
  );
}

/** The one action that fixes the chosen provider (decision 0137), or nothing while it is ready. */
function ProviderFix({
  provider,
  signingIn,
  onSignIn,
  onReplace,
}: {
  readonly provider: NonNullable<BotModelProvider>;
  readonly signingIn: boolean;
  readonly onSignIn: () => void;
  readonly onReplace: () => void;
}) {
  if (provider.kind === "plan") {
    const fix = provider.plan.readiness.fix;
    const action = readinessAction(fix);
    if (fix?.kind === "install" && action) {
      return (
        <a
          href={fix.guideUrl}
          target="_blank"
          rel="noreferrer"
          className={BOT_SETTINGS_FIX_ACTION_CLASS}
        >
          {action}
        </a>
      );
    }
    if (fix?.kind === "sign_in" && action) {
      return (
        <button
          type="button"
          className={BOT_SETTINGS_FIX_ACTION_CLASS}
          disabled={signingIn}
          onClick={onSignIn}
        >
          {action}
        </button>
      );
    }
    return null;
  }
  const { credential } = provider;
  const usageUrl = getModelProvider(credential.provider).usageUrl;
  if (credential.status === "invalid_key") {
    return (
      <button type="button" className={BOT_SETTINGS_FIX_ACTION_CLASS} onClick={onReplace}>
        Replace key
      </button>
    );
  }
  if (credential.status === "out_of_credit" && usageUrl) {
    return (
      <a href={usageUrl} target="_blank" rel="noreferrer" className={BOT_SETTINGS_FIX_ACTION_CLASS}>
        Add credit
      </a>
    );
  }
  return null;
}

function OptionText({ name, sub }: { readonly name: string; readonly sub?: ReactNode }) {
  return (
    <span className="flex min-w-0 flex-col">
      <span className="font-medium">{name}</span>
      {sub !== undefined && <span className="text-caption text-fg-muted">{sub}</span>}
    </span>
  );
}

/**
 * Provider row of the Bot model (decision 0137): one menu of coding plans, then API keys, each with
 * its readiness, ending in Add provider…; the second line is the chosen one's readiness and fix.
 */
export function ProviderRow({
  provider,
  codingPlans,
  credentials,
  computerLabel,
  disabled,
  signingIn,
  onSelectCodingPlan,
  onSelectCredential,
  onSignIn,
  onReplaceCredential,
  onOpenAddProvider,
}: {
  readonly provider: BotModelProvider;
  readonly codingPlans: readonly CodingPlanReadiness[];
  readonly credentials: readonly ModelCredentialSummary[];
  readonly computerLabel: string;
  readonly disabled: boolean;
  readonly signingIn: boolean;
  readonly onSelectCodingPlan: (plan: CodingPlanReadiness) => void;
  readonly onSelectCredential: (credential: ModelCredentialSummary) => void;
  readonly onSignIn: (plan: CodingPlanReadiness) => void;
  readonly onReplaceCredential: (credential: ModelCredentialSummary) => void;
  readonly onOpenAddProvider: () => void;
}) {
  const name = !provider
    ? "Choose…"
    : provider.kind === "plan"
      ? provider.plan.displayName
      : getCredentialDisplayName(provider.credential);
  const line = !provider
    ? { tone: readinessTone("no_model"), text: "No model", state: "no_model" }
    : provider.kind === "plan"
      ? planLine(provider.plan, computerLabel)
      : keyLine(provider.credential);
  const selected = !provider
    ? ""
    : provider.kind === "plan"
      ? `plan:${provider.plan.codingPlan}`
      : `key:${provider.credential.id}`;

  function select(value: string) {
    if (value === selected) return;
    const plan = codingPlans.find((item) => `plan:${item.codingPlan}` === value);
    if (plan) return onSelectCodingPlan(plan);
    const credential = credentials.find((item) => `key:${item.id}` === value);
    if (credential) onSelectCredential(credential);
  }

  return (
    <div data-slot="bot-model-provider-row" className={BOT_SETTINGS_ROW_CLASS}>
      <BotSettingsRowText title="Answers with" sub={<ReadinessLine {...line} />} />
      {provider && (
        <ProviderFix
          provider={provider}
          signingIn={signingIn}
          onSignIn={() => provider.kind === "plan" && onSignIn(provider.plan)}
          onReplace={() => provider.kind === "key" && onReplaceCredential(provider.credential)}
        />
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`Answers with: ${name}`}
            data-slot="bot-model-provider"
            disabled={disabled}
            className={BOT_SETTINGS_VALUE_MENU_CLASS}
          >
            {provider && <ProviderMark provider={provider} />}
            <span className="truncate">{name}</span>
            {CHEVRON}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuRadioGroup value={selected} onValueChange={select}>
            {codingPlans.map((plan) => (
              <DropdownMenuRadioItem
                key={plan.codingPlan}
                value={`plan:${plan.codingPlan}`}
                data-slot="bot-model-provider-option"
                data-coding-plan={plan.codingPlan}
              >
                <ProviderMark provider={{ kind: "plan", plan }} />
                <OptionText
                  name={plan.displayName}
                  sub={<ReadinessLine {...planLine(plan, computerLabel)} />}
                />
              </DropdownMenuRadioItem>
            ))}
            {credentials.map((credential) => (
              <DropdownMenuRadioItem
                key={credential.id}
                value={`key:${credential.id}`}
                data-slot="bot-model-provider-option"
                data-credential-id={credential.id}
              >
                <ProviderMark provider={{ kind: "key", credential }} />
                <OptionText
                  name={getCredentialDisplayName(credential)}
                  sub={<ReadinessLine {...keyLine(credential)} />}
                />
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem data-slot="add-provider-row-button" onSelect={onOpenAddProvider}>
            <span className={MARK_BOX}>
              <Plus aria-hidden="true" className="size-3.5" />
            </span>
            Add provider…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** Model or Thinking row of the Bot model (decision 0137): a label and a quiet value menu. */
export function ModelValueMenuRow({
  title,
  slot,
  row,
  disabled,
  onChange,
}: {
  readonly title: string;
  readonly slot: string;
  readonly row: ModelValueRow;
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
}) {
  return (
    <div className={BOT_SETTINGS_ROW_CLASS}>
      <BotSettingsRowText title={title} sub={row.sub} />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`${title}: ${row.valueName}`}
            data-slot={slot}
            disabled={disabled || row.disabled}
            className={BOT_SETTINGS_VALUE_MENU_CLASS}
          >
            <span className="truncate">{row.valueName}</span>
            {CHEVRON}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuRadioGroup
            value={row.value}
            onValueChange={(value) => value !== row.value && onChange(value)}
          >
            {row.choices.map((choice) => (
              <DropdownMenuRadioItem
                key={choice.value}
                value={choice.value}
                data-slot={`${slot}-option`}
                data-value={choice.value}
              >
                <OptionText name={choice.name} sub={choice.description} />
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
