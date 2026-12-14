import type { BotModelReadiness } from "@sigo/bots/contract";
import {
  type ByokProviderId,
  type CodingPlanReadiness,
  type ModelCredentialSummary,
  type ModelReadiness,
  type ModelReadinessState,
} from "@sigo/model-access/contract";
import {
  READINESS_DOT_CLASSES,
  readinessAction,
  readinessLabel,
  readinessTone,
} from "@sigo/model-access/headless";
import { Check, KeyRound, Trash2 } from "lucide-react";

import {
  AgentMark,
  BrandMark,
  INSET_GROUP_DIVIDER_CLASS,
  cn,
  type BrandMarkId,
} from "../../ui/index.ts";
import {
  BOT_SETTINGS_FIX_ACTION_CLASS,
  BOT_SETTINGS_ROW_CLASS,
  BotSettingsRowText,
} from "./bot-settings-section.tsx";

const PROVIDER_MARKS: Partial<Record<ByokProviderId, BrandMarkId>> = {
  anthropic: "anthropic",
  openai: "openai",
  google: "gemini",
};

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

function credentialReadiness(credential: ModelCredentialSummary): ModelReadiness {
  return credential.verifiedAt === null
    ? {
        state: "credential_rejected",
        credentialId: credential.id,
        fix: { kind: "replace_key", credentialId: credential.id },
        checkedAt: null,
      }
    : { state: "ready", credentialId: credential.id, fix: null, checkedAt: null };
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
  first,
  disabled,
  onSelect,
  onReplace,
  onDelete,
}: {
  credential: ModelCredentialSummary;
  selected: boolean;
  first: boolean;
  disabled: boolean;
  onSelect: () => void;
  onReplace: () => void;
  onDelete: () => void;
}) {
  const readiness = credentialReadiness(credential);
  const mark = PROVIDER_MARKS[credential.provider];
  const kind = credential.mode === "custom_https" ? "Custom endpoint" : "API key";
  const last4 = credential.keyHint.slice(credential.keyHint.lastIndexOf(".") + 1);
  return (
    <div
      data-slot="saved-credential-row"
      data-credential-id={credential.id}
      className={cn("group", !first && INSET_GROUP_DIVIDER_CLASS)}
    >
      <div className={BOT_SETTINGS_ROW_CLASS}>
        <button
          type="button"
          role="radio"
          aria-checked={selected}
          aria-label={credential.label}
          disabled={disabled}
          onClick={onSelect}
          className={RADIO_BUTTON}
        >
          <span className={MARK_BOX}>
            {mark ? (
              <BrandMark brand={mark} />
            ) : (
              <KeyRound aria-hidden="true" className="size-3.5" />
            )}
          </span>
          <BotSettingsRowText
            title={credential.label}
            sub={<ReadinessSub readiness={readiness} readyText={`${kind} ••••${last4}`} />}
          />
        </button>
        {readiness.state === "credential_rejected" && (
          <button type="button" className={BOT_SETTINGS_FIX_ACTION_CLASS} onClick={onReplace}>
            Replace key
          </button>
        )}
        <button
          type="button"
          aria-label={`Delete ${credential.label}`}
          onClick={onDelete}
          className="grid size-6 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-subtle opacity-0 transition-opacity outline-none group-focus-within:opacity-100 group-hover:opacity-100 hover:bg-fill-hover hover:text-danger focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          <Trash2 aria-hidden="true" className="size-3.5" />
        </button>
        <SelectedCheck on={selected} />
      </div>
      {selected && (
        <div
          data-slot="credential-model"
          className="-mt-1.5 flex items-center gap-2 pr-3 pb-2 pl-9.5"
        >
          <span className="flex-1 text-label text-fg-subtle">Model</span>
          <span className="truncate font-mono text-label text-fg-muted">{credential.modelId}</span>
        </div>
      )}
    </div>
  );
}
