import {
  codingPlanTarget,
  getCredentialDisplayName,
  type CodingPlanReadiness,
  type ModelAccessOverviewResponse,
  type ModelCredentialSummary,
  type ModelSlotTarget,
} from "@sigo/model-access/contract";
import { credentialTarget, keyName, readinessLabel } from "@sigo/model-access/headless";

import { AgentMark, DropdownMenuRadioGroup, DropdownMenuRadioItem } from "../../ui/index.ts";
import { ProviderMarkTile } from "./add-provider/index.ts";
import { BotSettingsChoice } from "./bot-settings-section.tsx";
import { NewBotRow } from "./new-bot-row.tsx";
import { useDiscoveryRefreshOnMount } from "./use-discovery-refresh.ts";

/** What can answer for a new Bot: a coding plan or an API key of its computer. */
export interface NewBotModelChoice {
  readonly value: string;
  readonly name: string;
  /** What kind it is, or what it still needs. */
  readonly note: string;
  /** How the sentence below names it: "on your Codex plan". */
  readonly means: string;
  readonly target: ModelSlotTarget;
  readonly mark:
    | { readonly plan: CodingPlanReadiness["codingPlan"] }
    | { readonly key: ModelCredentialSummary["provider"] };
}

/**
 * The ready ones first; a plan that needs a sign-in can be chosen too, and the Bot then asks for it. A plan whose agent
 * is not on the computer is not offered.
 */
export function newBotModelChoices(
  overview: ModelAccessOverviewResponse | undefined,
): readonly NewBotModelChoice[] {
  const installed = (overview?.codingPlans ?? []).filter(
    ({ readiness }) => readiness.state !== "not_found",
  );
  const plans = installed.map((plan) => ({
    ready: plan.readiness.state === "ready",
    value: `plan:${plan.codingPlan}`,
    name: plan.displayName,
    note: plan.readiness.state === "ready" ? "Your plan" : readinessLabel(plan.readiness),
    means: `on your ${plan.displayName} plan`,
    target: codingPlanTarget(plan.codingPlan),
    mark: { plan: plan.codingPlan },
  }));
  const keys = (overview?.credentials ?? []).flatMap((credential) => {
    const target = credentialTarget(credential, overview?.botModels);
    if (!target || credential.status !== "ok") return [];
    return {
      ready: true,
      value: `key:${credential.id}`,
      name: keyName(credential, target),
      note: "API key",
      means: `with your ${getCredentialDisplayName(credential)} key`,
      target,
      mark: { key: credential.provider },
    };
  });
  return [...plans.filter(({ ready }) => ready), ...keys, ...plans.filter(({ ready }) => !ready)];
}

/**
 * `Model` of New Bot (DeskBotNew `state=models|noModel`, decision 0225): already answered with what is ready on the
 * computer. Showing it looks again, so it knows of agents installed or signed in since.
 */
export function NewBotModelRow({
  environmentId,
  choices,
  chosen,
  onChoose,
}: {
  readonly environmentId: string;
  readonly choices: readonly NewBotModelChoice[];
  readonly chosen: NewBotModelChoice | undefined;
  readonly onChoose: (value: string) => void;
}) {
  useDiscoveryRefreshOnMount(environmentId);
  return (
    <NewBotRow
      title="Model"
      slot="new-bot-model"
      value={chosen?.name}
      mark={chosen && <ChoiceMark mark={chosen.mark} />}
      disabled={choices.length === 0}
    >
      <DropdownMenuRadioGroup value={chosen?.value ?? ""} onValueChange={onChoose}>
        {choices.map(({ value, name, note }) => (
          <DropdownMenuRadioItem key={value} value={value}>
            <BotSettingsChoice name={name} note={note} />
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </NewBotRow>
  );
}

function ChoiceMark({ mark }: { readonly mark: NewBotModelChoice["mark"] }) {
  return "plan" in mark ? (
    <AgentMark agent={mark.plan} aria-hidden="true" />
  ) : (
    <ProviderMarkTile markId={mark.key} label="" size="sm" decorative className="size-4" />
  );
}
