import type { BotModelReadiness } from "@sigo/bots/contract";
import {
  codingPlanTarget,
  type CliSubscriptionKind,
  type ModelCredentialSummary,
} from "@sigo/model-access/contract";
import { Plus } from "lucide-react";
import { useEffect, useState } from "react";

import { INSET_GROUP_CLASS, INSET_GROUP_DIVIDER_CLASS, cn, toast } from "../../ui/index.ts";
import { BotCredentialForm } from "./bot-credential-form.tsx";
import { CodingPlanRow, CredentialRow, MARK_BOX } from "./bot-model-rows.tsx";
import {
  BOT_SETTINGS_ROW_BUTTON_CLASS,
  BOT_SETTINGS_ROW_CLASS,
  BotSettingsSection,
} from "./bot-settings-section.tsx";
import {
  ModelAccessRequestError,
  useModelAccessMutations,
  useModelAccessOverview,
} from "./model-access-api.ts";
import { useCodingPlanSignIn } from "./use-coding-plan-sign-in.ts";
import { useDiscoveryRefreshOnMount } from "./use-discovery-refresh.ts";

/**
 * `Bot model` section of Bot settings (ADR-0057, decisions 0122 and 0132): one list of coding plans
 * and saved keys, each with its readiness on the Bot's computer and the one action that fixes it; a
 * selection that is not ready can still be saved. `Add provider…` adds an API key or custom endpoint.
 * There is no hosted option and no manual scan: opening the section refreshes host runtime discovery.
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
  const overviewQuery = useModelAccessOverview(environmentId, botId);
  const { upsertCredential, deleteCredential, updateSlots } =
    useModelAccessMutations(environmentId);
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
      <BotSettingsSection label="Bot model">
        <div className={cn(INSET_GROUP_CLASS, BOT_SETTINGS_ROW_CLASS, "text-fg-subtle")}>
          {overviewQuery.isError ? "Could not load the Bot model." : "Loading the Bot model…"}
        </div>
      </BotSettingsSection>
    );
  }

  const brain = overview.botModel?.brain;
  const readiness = modelReadiness ?? overview.readiness;
  const { codingPlans, credentials } = overview;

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

  const addingProvider = form !== undefined && form.replaceId === undefined;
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
            disabled={updateSlots.isPending}
            onSelect={() => selectCodingPlan(plan.codingPlan)}
            onSignIn={() => signIn.start(plan.codingPlan)}
            signingIn={signIn.pending}
          />
        ))}
        {credentials.map((credential, index) => (
          <CredentialRow
            key={credential.id}
            credential={credential}
            first={codingPlans.length === 0 && index === 0}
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
        <button
          type="button"
          data-slot="add-provider-row"
          aria-expanded={addingProvider}
          onClick={() => setForm(addingProvider ? undefined : {})}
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
      {form && (
        <BotCredentialForm
          key={form.replaceId ?? "new"}
          replacing={credentials.find((item) => item.id === form.replaceId)}
          saving={upsertCredential.isPending}
          error={formError}
          onCancel={() => {
            setForm(undefined);
            setFormError(null);
          }}
          onSave={saveCredential}
        />
      )}
      <p data-slot="bot-model-footnote" className="m-0 px-1 text-label text-fg-subtle">
        Routines use the same model.
      </p>
    </BotSettingsSection>
  );
}
