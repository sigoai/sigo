import type { BotModelReadiness } from "@sigo/bots/contract";
import {
  codingPlanTarget,
  type CliSubscriptionKind,
  type ModelCredentialSummary,
} from "@sigo/model-access/contract";
import {
  botModelTypeOf,
  readinessCheckedNote,
  type BotModelType,
} from "@sigo/model-access/headless";
import { Plus } from "lucide-react";
import { useEffect, useState } from "react";

import { Button, SegmentedToggleGroup, SegmentedToggleGroupItem, toast } from "../../ui/index.ts";
import { useNow } from "../workbench/use-now.ts";
import { BotCredentialForm } from "./bot-credential-form.tsx";
import { CodingPlanRow, CredentialRow } from "./bot-model-rows.tsx";
import {
  ModelAccessRequestError,
  useModelAccessMutations,
  useModelAccessOverview,
} from "./model-access-api.ts";
import { useCodingPlanSignIn } from "./use-coding-plan-sign-in.ts";
import { useDiscoveryRefreshOnMount } from "./use-discovery-refresh.ts";

const TYPE_LABELS: Readonly<Record<BotModelType, string>> = {
  plan: "Coding plan",
  byok_api: "API key",
  custom_https: "Custom endpoint",
};

/**
 * `Bot model` section of Bot settings (ADR-0057, decision 0122): `Coding plan` / `API key` /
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
  const modelType = chosenType ?? botModelTypeOf(brain?.mode);
  const readiness = modelReadiness ?? overview.readiness;
  const credentials = overview.credentials.filter((item) => item.mode === modelType);

  function selectCodingPlan(codingPlan: CliSubscriptionKind) {
    updateSlots.mutate(
      {
        botId,
        brain: codingPlanTarget(codingPlan),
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
        Checked on {computerLabel} {readinessCheckedNote(readiness?.checkedAt ?? null, now)}.
        Routines use the same model.
      </p>
    </section>
  );
}
