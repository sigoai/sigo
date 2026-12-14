import {
  CLI_SUBSCRIPTION_KINDS,
  CODING_PLAN_SETUP,
  brainAdapterForCliKind,
  getModelProvider,
  subscriptionKeyForCli,
  type CliSubscriptionKind,
  type CodingPlanReadiness,
  type DetectedCliAgent,
  type ModelCredentialSummary,
  type ModelReadiness,
  type ModelReadinessFix,
  type ModelReadinessState,
  type ModelSlotConfig,
  type ModelSlotTarget,
  type NormalizedModelError,
  type QuotaWindowState,
} from "../contract.ts";
import { resolveBotModel } from "./bot-model-resolution.ts";

/** Everything Model readiness needs; computing it does no I/O. */
export interface ModelReadinessInput {
  /** The Bot model selection; `undefined` when the Bot has no model selected. */
  readonly selection: ModelSlotConfig | undefined;
  /** Host runtime discovery result for the Bot's environment (empty before discovery ran). */
  readonly discovery: readonly DetectedCliAgent[];
  readonly credentials: readonly ModelCredentialSummary[];
  /** Coding plan quota windows (ADR-0032), which Agent limits also report into (ADR-0053). */
  readonly quotaWindows: readonly QuotaWindowState[];
}

function checkedAtOf(discovery: readonly DetectedCliAgent[]): number | null {
  return discovery.length === 0 ? null : Math.max(...discovery.map((agent) => agent.updatedAt));
}

function codingPlanFix(
  state: ModelReadinessState,
  codingPlan: CliSubscriptionKind,
  resetsAt: number | null,
): ModelReadinessFix {
  const setup = CODING_PLAN_SETUP[codingPlan];
  switch (state) {
    case "not_found":
      return {
        kind: "install",
        codingPlan,
        ...(setup.installCommand !== undefined && { command: setup.installCommand }),
        guideUrl: setup.installGuideUrl,
      };
    case "sign_in_required":
      return { kind: "sign_in", codingPlan, command: setup.signInCommand };
    case "limit_reached":
      return { kind: "wait_for_reset", resetsAt };
    default:
      return { kind: "open_model_settings" };
  }
}

function stateForError(error: NormalizedModelError): ModelReadinessState {
  switch (error.kind) {
    case "cli_unavailable":
      return "not_found";
    case "sign_in_required":
      return "sign_in_required";
    case "quota_exhausted":
    case "billing_disabled":
      return "limit_reached";
    case "credential_missing":
    case "auth_failed":
      return "credential_rejected";
    default:
      return "no_model";
  }
}

function fixFor(
  state: ModelReadinessState,
  target: ModelSlotTarget,
  quotaWindows: readonly QuotaWindowState[],
  credentials: readonly ModelCredentialSummary[],
): ModelReadinessFix | null {
  if (state === "ready") return null;
  if (state === "credential_rejected") {
    return {
      kind: "replace_key",
      ...(target.credentialId !== undefined && { credentialId: target.credentialId }),
    };
  }
  if (state === "limit_reached" && (target.mode === "byok_api" || target.mode === "custom_https")) {
    const credential = target.credentialId
      ? credentials.find((item) => item.id === target.credentialId)
      : credentials.find((item) => item.mode === target.mode && item.provider === target.provider);
    const providerDef = credential ? getModelProvider(credential.provider) : undefined;
    const credentialId = credential?.id ?? target.credentialId;
    return {
      kind: "add_credit",
      ...(credentialId !== undefined && { credentialId }),
      ...(providerDef !== undefined && { providerName: providerDef.displayName }),
      ...(providerDef?.usageUrl !== undefined && { billingUrl: providerDef.usageUrl }),
    };
  }
  if (target.mode !== "subscription_cli" || state === "no_model") {
    return { kind: "open_model_settings" };
  }
  const codingPlan = target.cliKind ?? "claude-code";
  const window = quotaWindows.find(
    (candidate) => candidate.subscriptionKey === subscriptionKeyForCli(codingPlan),
  );
  return codingPlanFix(state, codingPlan, window?.resetsAt ?? null);
}

/**
 * The Model readiness of a Bot (ADR-0057): `ready`, or the state and the one fix that makes it
 * ready. Built on the same `resolveBotModel` a Bot turn uses, so readiness and turns never disagree.
 */
export function botModelReadiness(input: ModelReadinessInput): ModelReadiness {
  const checkedAt = checkedAtOf(input.discovery);
  const selection = input.selection;
  if (!selection) {
    return { state: "no_model", fix: { kind: "open_model_settings" }, checkedAt };
  }
  const target = selection.brain;
  const exhaustedSubscriptions = new Set(
    input.quotaWindows
      .filter((window) => window.status === "exhausted")
      .map((window) => window.subscriptionKey),
  );
  const resolution = resolveBotModel({
    selection,
    slot: "brain",
    discovery: input.discovery,
    credentials: input.credentials,
    exhaustedSubscriptions,
  });
  const state = resolution.ok ? "ready" : stateForError(resolution.error.error);
  return {
    state,
    ...(target.mode === "subscription_cli" && { codingPlan: target.cliKind ?? "claude-code" }),
    ...((target.mode === "byok_api" || target.mode === "custom_https") &&
      target.credentialId !== undefined && { credentialId: target.credentialId }),
    fix: fixFor(state, target, input.quotaWindows, input.credentials),
    checkedAt,
  };
}

/** Readiness of every coding plan on the environment, in pick order (Claude Code, Codex, Antigravity). */
export function codingPlanReadiness(
  input: Omit<ModelReadinessInput, "selection">,
): CodingPlanReadiness[] {
  return CLI_SUBSCRIPTION_KINDS.map((codingPlan) => {
    const brain: ModelSlotTarget = {
      mode: "subscription_cli",
      provider: brainAdapterForCliKind(codingPlan),
      modelId: codingPlan,
      cliKind: codingPlan,
    };
    return {
      codingPlan,
      displayName: CODING_PLAN_SETUP[codingPlan].displayName,
      readiness: botModelReadiness({
        ...input,
        selection: { botId: codingPlan, brain, routineCheap: brain, updatedAt: 0 },
      }),
    };
  });
}
