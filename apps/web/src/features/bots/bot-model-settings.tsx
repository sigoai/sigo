import type { BotModelReadiness } from "@sigo/bots/contract";
import {
  brainAdapterForCliKind,
  type CliSubscriptionKind,
  type CodingPlanReadiness,
  type ModelCredentialSummary,
  type ModelReadiness,
  type ModelReadinessState,
} from "@sigo/model-access/contract";
import {
  readinessAction,
  readinessLabel,
  readinessTone,
  type ReadinessTone,
} from "@sigo/model-access/headless";
import { Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";

import {
  Button,
  SegmentedToggleGroup,
  SegmentedToggleGroupItem,
  cn,
  toast,
} from "../../ui/index.ts";
import { useNow } from "../workbench/use-now.ts";
import { BotCredentialForm, PROVIDER_LABELS, type CredentialMode } from "./bot-credential-form.tsx";
import {
  ModelAccessRequestError,
  useModelAccessMutations,
  useModelAccessOverview,
} from "./model-access-api.ts";
import { useCodingPlanSignIn } from "./use-coding-plan-sign-in.ts";
import { useDiscoveryRefreshOnMount } from "./use-discovery-refresh.ts";

type BotModelType = "plan" | CredentialMode;

const TYPE_LABELS: Readonly<Record<BotModelType, string>> = {
  plan: "Coding plan",
  byok_api: "API key",
  custom_https: "Custom endpoint",
};

const CODING_PLAN_MODEL_IDS: Readonly<Record<CliSubscriptionKind, string>> = {
  "claude-code": "claude-sonnet-4-5",
  codex: "gpt-5-codex",
  antigravity: "antigravity-pro",
};

const DOT_TONES: Readonly<Record<ReadinessTone, string>> = {
  done: "bg-status-done",
  attention: "bg-status-attention",
  absent: "border border-fg-subtle",
  danger: "bg-danger",
};

function ReadinessDot({ state }: { state: ModelReadinessState }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "box-border size-1.75 flex-none rounded-capsule",
        DOT_TONES[readinessTone(state)],
      )}
    />
  );
}

function ReadinessNote({ readiness }: { readiness: ModelReadiness | BotModelReadiness }) {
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

function checkedNote(checkedAt: number | null, now: number): string {
  if (checkedAt === null) return "not checked yet";
  const minutes = Math.floor(Math.max(0, now - checkedAt) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  return `${Math.floor(minutes / 60)} h ago`;
}

function typeOf(mode: string | undefined): BotModelType {
  return mode === "byok_api" || mode === "custom_https" ? mode : "plan";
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

function CodingPlanRow({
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

function CredentialRow({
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

/**
 * `Bot model` section of Bot settings (ADR-0057, decision 0119): `Coding plan` / `API key` /
 * `Custom endpoint`. Every coding plan shows its Model readiness on the Bot's computer and the one
 * action that fixes it; a selection that is not ready can still be saved. There is no hosted option
 * and no manual scan: opening the section refreshes host runtime discovery.
 */
export function BotModelSettingsSection({
  environmentId,
  botId,
  computerLabel,
  modelReadiness,
}: {
  environmentId: string;
  botId: string;
  /** How sentences name the Bot's computer, for example `this computer`. */
  computerLabel: string;
  /** Model readiness pushed on the Bot stream; newer than the overview when present. */
  modelReadiness?: BotModelReadiness | undefined;
}) {
  const now = useNow();
  const overviewQuery = useModelAccessOverview(environmentId, botId);
  const { upsertCredential, deleteCredential, updateSlots } =
    useModelAccessMutations(environmentId);
  const [chosenType, setChosenType] = useState<BotModelType | undefined>(undefined);
  const [form, setForm] = useState<{ readonly replaceId?: string } | undefined>(undefined);
  const [formError, setFormError] = useState<string | null>(null);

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
        <div className="rounded-card bg-fill-regular px-3 py-2.5 text-caption text-fg-subtle">
          {overviewQuery.isError ? "Could not load the Bot model." : "Loading the Bot model…"}
        </div>
      </section>
    );
  }

  const brain = overview.botModel?.brain;
  const modelType = chosenType ?? typeOf(brain?.mode);
  const readiness = modelReadiness ?? overview.readiness;
  const credentials = overview.credentials.filter((item) => item.mode === modelType);

  function selectCodingPlan(codingPlan: CliSubscriptionKind) {
    updateSlots.mutate(
      {
        botId,
        brain: {
          mode: "subscription_cli",
          provider: brainAdapterForCliKind(codingPlan),
          modelId: CODING_PLAN_MODEL_IDS[codingPlan],
          cliKind: codingPlan,
        },
      },
      { onError: () => toast.error("Could not change the Bot model.") },
    );
  }

  function selectCredential(credential: ModelCredentialSummary) {
    updateSlots.mutate(
      {
        botId,
        brain: {
          mode: credential.mode,
          provider: credential.provider,
          modelId: credential.modelId,
          credentialId: credential.id,
        },
      },
      { onError: () => toast.error("Could not change the Bot model.") },
    );
  }

  function saveCredential(request: Parameters<typeof upsertCredential.mutate>[0]) {
    setFormError(null);
    upsertCredential.mutate(request, {
      onSuccess({ credential }) {
        toast.success(`Saved ${credential.label}`);
        setForm(undefined);
        selectCredential(credential);
      },
      onError(error) {
        setFormError(
          error instanceof ModelAccessRequestError
            ? error.message
            : "Could not verify and save the key.",
        );
      },
    });
  }

  return (
    <section data-slot="bot-model-settings" aria-label="Bot model" className="flex flex-col gap-2">
      <h3 className="m-0 px-1 text-body font-bold text-fg">Bot model</h3>
      <SegmentedToggleGroup
        type="single"
        segmentSize="sm"
        aria-label="Bot model type"
        value={modelType}
        onValueChange={(next) => {
          if (next === "plan" || next === "byok_api" || next === "custom_https") {
            setChosenType(next);
            setForm(undefined);
          }
        }}
        className="flex w-full"
      >
        {(["plan", "byok_api", "custom_https"] as const).map((type) => (
          <SegmentedToggleGroupItem
            key={type}
            value={type}
            data-slot="bot-model-type"
            data-type={type}
            className="flex-1 px-1 text-label whitespace-nowrap"
          >
            {TYPE_LABELS[type]}
          </SegmentedToggleGroupItem>
        ))}
      </SegmentedToggleGroup>

      {modelType === "plan" ? (
        <>
          {readiness?.state === "no_model" && (
            <p className="m-0 px-1 text-caption text-fg-muted">
              No coding plan is ready on {computerLabel} yet. Sign in to one below, or use an API
              key.
            </p>
          )}
          <div
            role="radiogroup"
            aria-label="Coding plan"
            className="overflow-hidden rounded-card bg-fill-regular"
          >
            {overview.codingPlans.map((plan, index) => (
              <CodingPlanRow
                key={plan.codingPlan}
                plan={plan}
                first={index === 0}
                selected={brain?.mode === "subscription_cli" && brain.cliKind === plan.codingPlan}
                disabled={updateSlots.isPending}
                onSelect={() => selectCodingPlan(plan.codingPlan)}
                onSignIn={() => signIn.start(plan.codingPlan)}
                signingIn={signIn.pending}
              />
            ))}
          </div>
        </>
      ) : (
        <>
          {credentials.length > 0 && (
            <div
              role="radiogroup"
              aria-label={TYPE_LABELS[modelType]}
              className="overflow-hidden rounded-card bg-fill-regular"
            >
              {credentials.map((credential, index) => (
                <CredentialRow
                  key={credential.id}
                  credential={credential}
                  first={index === 0}
                  selected={brain?.credentialId === credential.id}
                  disabled={updateSlots.isPending}
                  onSelect={() => selectCredential(credential)}
                  onReplace={() => setForm({ replaceId: credential.id })}
                  onDelete={() =>
                    deleteCredential.mutate(credential.id, {
                      onSuccess: () => toast.success(`Removed ${credential.label}`),
                    })
                  }
                />
              ))}
            </div>
          )}
          {form ? (
            <BotCredentialForm
              key={`${modelType}-${form.replaceId ?? "new"}`}
              mode={modelType}
              replacing={overview.credentials.find((item) => item.id === form.replaceId)}
              saving={upsertCredential.isPending}
              error={formError}
              onCancel={() => {
                setForm(undefined);
                setFormError(null);
              }}
              onSave={saveCredential}
            />
          ) : (
            <Button
              type="button"
              size="small"
              variant="secondary"
              data-slot="add-credential-toggle"
              className="self-start"
              onClick={() => setForm({})}
            >
              <Plus aria-hidden="true" className="size-3" />
              {modelType === "byok_api" ? "Add API key" : "Add custom endpoint"}
            </Button>
          )}
        </>
      )}

      <p data-slot="bot-model-footnote" className="m-0 px-1 text-caption text-fg-subtle">
        Checked on {computerLabel} {checkedNote(readiness?.checkedAt ?? null, now)}. Routines use
        the same model.
      </p>
    </section>
  );
}
