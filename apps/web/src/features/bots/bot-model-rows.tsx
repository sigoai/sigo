import type { BotModelReadiness } from "@sigo/bots/contract";
import {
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
import { Trash2 } from "lucide-react";

import { cn } from "../../ui/index.ts";
import { PROVIDER_LABELS } from "./bot-credential-form.tsx";

export function ReadinessDot({ state }: { state: ModelReadinessState }) {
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

export function ReadinessNote({ readiness }: { readiness: ModelReadiness | BotModelReadiness }) {
  return (
    <span
      data-slot="model-readiness"
      data-state={readiness.state}
      className="flex items-center gap-1.25 text-caption text-fg-muted"
    >
      <ReadinessDot state={readiness.state} />
      {readinessLabel(readiness)}
    </span>
  );
}

const SMALL_ACTION =
  "inline-flex h-6.5 flex-none cursor-pointer items-center rounded-capsule border-0 bg-surface-popover px-3 text-label font-medium text-fg no-underline shadow-rest ring-1 ring-line-hair transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:text-fg-disabled";

function RadioMark({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "box-border grid size-4 flex-none place-items-center rounded-capsule border-2",
        on ? "border-accent" : "border-line-control",
      )}
    >
      {on && <span className="size-2 rounded-capsule bg-accent" />}
    </span>
  );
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
  const provider = PROVIDER_LABELS[credential.provider];
  return (
    <div
      data-slot="saved-credential-row"
      data-credential-id={credential.id}
      className={cn(
        "flex min-h-13 items-center gap-2.5 px-3 py-2 text-body",
        !first && "border-t border-line-hair",
      )}
    >
      <button
        type="button"
        role="radio"
        aria-checked={selected}
        aria-label={credential.label}
        disabled={disabled}
        onClick={onSelect}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 border-0 bg-transparent p-0 text-left text-fg outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        <RadioMark on={selected} />
        <span
          aria-hidden="true"
          className="grid size-7 flex-none place-items-center rounded-tile bg-fill-regular text-label font-semibold text-fg-muted"
        >
          {provider.slice(0, 1)}
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate leading-4.5 font-medium">{credential.label}</span>
          <span className="truncate font-mono text-caption text-fg-subtle">
            {credential.modelId} · {credential.keyHint}
          </span>
          <ReadinessNote readiness={readiness} />
        </span>
      </button>
      {readiness.state === "credential_rejected" && (
        <button type="button" className={SMALL_ACTION} onClick={onReplace}>
          Replace key
        </button>
      )}
      <button
        type="button"
        aria-label={`Delete ${credential.label}`}
        onClick={onDelete}
        className="grid size-6 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-subtle transition-colors hover:bg-fill-hover hover:text-danger"
      >
        <Trash2 aria-hidden="true" className="size-3.5" />
      </button>
    </div>
  );
}
