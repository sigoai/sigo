// Every model a Bot can work with as one list: each coding plan and key with its models under it (decision 0245).
// New Bot and the Model page of the phone share it.
import {
  codingPlanModelId,
  codingPlanTarget,
  getCredentialDisplayName,
  type CodingPlanReadiness,
  type ModelAccessOverviewResponse,
  type ModelCredentialSummary,
  type ModelSlotTarget,
} from "../contract.ts";
import { credentialTarget } from "./bot-model-choice.ts";
import { botModelValueRows, withModel, type ModelValueRow } from "./bot-model-values.ts";
import { readinessLabel } from "./readiness-copy.ts";

export type ModelOverview = Pick<
  ModelAccessOverviewResponse,
  "botModels" | "codingPlans" | "codingPlanChoices" | "credentials"
>;

export interface ModelEntry {
  readonly value: string;
  readonly name: string;
  readonly note?: string | undefined;
  readonly target: ModelSlotTarget;
  /** It is the one in use. */
  readonly on: boolean;
}

interface Group {
  readonly id: string;
  readonly name: string;
  /** What kind it is, or what it still needs. */
  readonly note: string;
  readonly ready: boolean;
  /** It is the one in use, even if it cannot answer now. */
  readonly used: boolean;
  /** What a Bot gets when this is chosen and no model yet. None for a custom endpoint whose model is not known. */
  readonly target: ModelSlotTarget | undefined;
  /** Of a plan that is not ready: only its default. Of a key that cannot answer: none, unless it is used. */
  readonly entries: readonly ModelEntry[];
}

export type ModelGroup = Group &
  (
    | { readonly plan: CodingPlanReadiness; readonly credential?: undefined }
    | { readonly plan?: undefined; readonly credential: ModelCredentialSummary }
  );

function choicesOf(overview: ModelOverview | undefined, brain: ModelSlotTarget | undefined) {
  return overview?.codingPlanChoices?.find(
    ({ codingPlan }) => brain?.mode === "subscription_cli" && codingPlan === brain.cliKind,
  );
}

function planOf(overview: ModelOverview | undefined, brain: ModelSlotTarget | undefined) {
  return overview?.codingPlans.find(
    ({ codingPlan }) => brain?.mode === "subscription_cli" && codingPlan === brain.cliKind,
  );
}

function entriesOf(
  id: string,
  { choices }: ModelValueRow,
  target: ModelSlotTarget,
  used: boolean,
): readonly ModelEntry[] {
  const modelId = codingPlanModelId(target);
  const known = choices.some(({ value }) => value === modelId);
  // A model that is in use, or the one of a custom endpoint, may be on no list.
  return [...choices, ...(known ? [] : [{ value: modelId, name: modelId, description: "" }])].map(
    ({ value, name, description }) => ({
      value: `${id}/${value}`,
      name,
      // The default needs its words, and one model of a key is the usual choice. The others are their names.
      note: value === "default" || description === "Recommended" ? description : undefined,
      target: { ...target, modelId: value },
      on: used && value === modelId,
    }),
  );
}

/** The ready ones first, each with its models; then what still needs something. `brain` is what is in use. */
export function modelGroups(
  overview: ModelOverview | undefined,
  brain: ModelSlotTarget | undefined,
): readonly ModelGroup[] {
  const plans = (overview?.codingPlans ?? []).map((plan): ModelGroup => {
    const id = `plan:${plan.codingPlan}`;
    const ready = plan.readiness.state === "ready";
    const used = brain?.mode === "subscription_cli" && brain.cliKind === plan.codingPlan;
    const target = used ? brain : codingPlanTarget(plan.codingPlan);
    const { model } = botModelValueRows({
      brain: target,
      plan,
      credential: undefined,
      choices: choicesOf(overview, target),
      ready: true,
    });
    return {
      id,
      plan,
      name: plan.displayName,
      note: ready ? "Your plan" : readinessLabel(plan.readiness),
      ready,
      used,
      target,
      entries: ready
        ? entriesOf(id, model, target, used)
        : [{ value: id, name: plan.displayName, target, on: used }],
    };
  });
  const keys = (overview?.credentials ?? []).map((credential, _index, all): ModelGroup => {
    const id = `key:${credential.id}`;
    const used = brain?.mode !== "subscription_cli" && brain?.credentialId === credential.id;
    const target = credentialTarget(credential, overview?.botModels, brain);
    const ready = credential.status === "ok";
    const { model } = botModelValueRows({
      brain: target,
      plan: undefined,
      credential,
      choices: undefined,
      ready: true,
    });
    const twins = all.filter(({ provider }) => provider === credential.provider).length > 1;
    const last4 = credential.keyLast4.trim();
    return {
      id,
      credential,
      name: getCredentialDisplayName(credential),
      note: twins && last4 ? `API key \u2022\u2022\u2022\u2022${last4}` : "API key",
      ready,
      used,
      target,
      entries: (ready || used) && target ? entriesOf(id, model, target, used) : [],
    };
  });
  const all = [...plans, ...keys];
  return [...all.filter(({ ready }) => ready), ...all.filter(({ ready }) => !ready)];
}

/** What New Bot can start with: a plan that needs a sign-in too, because the new Bot asks for it. */
export function newBotModelGroups(
  overview: ModelOverview | undefined,
  brain: ModelSlotTarget | undefined,
): readonly ModelGroup[] {
  return modelGroups(overview, brain).filter(
    ({ entries, plan }) => entries.length > 0 && plan?.readiness.state !== "not_found",
  );
}

/** Its name in a menu, where nothing can stand beside it: what a plan still needs, and which of two keys it is. */
export function providerLabel({ name, note, plan, ready }: ModelGroup): string {
  return (plan ? ready : note === "API key") ? name : `${name} \u00b7 ${note}`;
}

export interface ChosenModel {
  readonly group: ModelGroup;
  readonly entry: ModelEntry;
  /** One value for the row: the default says whose it is. */
  readonly label: string;
  /** How the sentence of New Bot names it: "on your Codex plan". */
  readonly means: string;
}

export function chosenModel(groups: readonly ModelGroup[]): ChosenModel | undefined {
  for (const group of groups) {
    const entry = group.entries.find(({ on }) => on);
    if (entry)
      return {
        group,
        entry,
        label:
          group.plan && group.ready && entry.target.modelId === "default"
            ? `${group.name} \u00b7 ${entry.name}`
            : entry.name,
        means: group.plan ? `on your ${group.name} plan` : `with your ${group.name} key`,
      };
  }
  return undefined;
}

/** The levels of the model in use. Undefined where there is nothing to choose, such as with an API key. */
export function thinkingLevels(
  overview: ModelOverview | undefined,
  brain: ModelSlotTarget | undefined,
): ModelValueRow | undefined {
  const plan = planOf(overview, brain);
  const { thinking } = botModelValueRows({
    brain,
    plan,
    credential: undefined,
    choices: choicesOf(overview, brain),
    ready: plan?.readiness.state === "ready",
  });
  return thinking.disabled ? undefined : thinking;
}

/** Another model. Within one plan the level stays where the new model has it. */
export function chooseModel(
  overview: ModelOverview | undefined,
  brain: ModelSlotTarget | undefined,
  { target }: ModelEntry,
): ModelSlotTarget {
  return brain && target.mode === "subscription_cli" && brain.cliKind === target.cliKind
    ? withModel(brain, target.modelId, choicesOf(overview, brain))
    : target;
}
