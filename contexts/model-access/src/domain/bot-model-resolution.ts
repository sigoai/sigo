import type { BrainModelRef } from "@sigo/bot-tooling";

import {
  brainAdapterForCliKind,
  subscriptionKeyForCli,
  type DetectedCliAgent,
  type ModelCredentialSummary,
  type ModelSlotConfig,
  type ModelSlotKind,
  type ModelSlotTarget,
  type NormalizedModelError,
} from "../contract.ts";
import { ModelAccessError } from "./model-access-error.ts";

const CREDENTIAL_PROVIDER_PREFIX = "cred:";

/** Provider ID under which a saved API key or custom endpoint credential is registered with the Bot brain. */
export function providerIdForCredential(credentialId: string): string {
  return `${CREDENTIAL_PROVIDER_PREFIX}${credentialId}`;
}

/** Whether a brain provider ID belongs to a saved credential (see `providerIdForCredential`). */
export function isCredentialProviderId(providerId: string): boolean {
  return providerId.startsWith(CREDENTIAL_PROVIDER_PREFIX);
}

/** Everything the Bot model resolution needs; no I/O happens during resolution. */
export interface BotModelResolutionInput {
  /** The Bot model selection; `undefined` when the Bot has no model selected. */
  readonly selection: ModelSlotConfig | undefined;
  /** Which slot of the selection the turn uses. */
  readonly slot: ModelSlotKind;
  /** Host runtime discovery result for the Bot's environment. */
  readonly discovery: readonly DetectedCliAgent[];
  /** Saved API key and custom endpoint credentials on the Bot's environment. */
  readonly credentials: readonly ModelCredentialSummary[];
  /** Subscription keys whose coding plan quota window is currently exhausted. */
  readonly exhaustedSubscriptions: ReadonlySet<string>;
  readonly hosted: { readonly configured: boolean; readonly circuitOpen: boolean };
  /**
   * Provider IDs currently registered in the brain provider registry. Omitted when only checking
   * whether the selection can answer on the environment (Model readiness), not brain wiring.
   */
  readonly registeredProviders?: ReadonlySet<string> | undefined;
}

export type BotModelResolution =
  | { readonly ok: true; readonly model: BrainModelRef }
  | { readonly ok: false; readonly error: ModelAccessError };

function fail(error: NormalizedModelError): BotModelResolution {
  return { ok: false, error: new ModelAccessError(error) };
}

function resolveCredentialTarget(
  target: ModelSlotTarget,
  input: BotModelResolutionInput,
): BotModelResolution {
  const credential = target.credentialId
    ? input.credentials.find((item) => item.id === target.credentialId)
    : input.credentials.find(
        (item) => item.mode === target.mode && item.provider === target.provider,
      );
  const label = target.mode === "custom_https" ? "custom endpoint" : "API key";
  if (!credential) {
    return fail({
      kind: "credential_missing",
      code: "credential_missing",
      message: `The selected ${label} credential is missing. Update the Bot model instead of falling back to another billing mode.`,
      retryable: false,
      billingMode: target.mode,
    });
  }
  if (credential.verifiedAt === null) {
    return fail({
      kind: "auth_failed",
      code: "credential_rejected",
      message: `The provider rejected the selected ${label}. Replace the key in the Bot model settings.`,
      retryable: false,
      billingMode: target.mode,
    });
  }
  const providerId = providerIdForCredential(credential.id);
  if (input.registeredProviders && !input.registeredProviders.has(providerId)) {
    return fail({
      kind: "credential_missing",
      code: "credential_provider_missing",
      message: `The selected ${label} credential is not registered with the Bot brain.`,
      retryable: false,
      billingMode: target.mode,
      detail: "Save the credential again in the Bot model settings.",
    });
  }
  return { ok: true, model: { provider: providerId, modelId: credential.modelId } };
}

function resolveCodingPlanTarget(
  target: ModelSlotTarget,
  input: BotModelResolutionInput,
): BotModelResolution {
  const cliKind = target.cliKind ?? "claude-code";
  if (input.exhaustedSubscriptions.has(subscriptionKeyForCli(cliKind))) {
    return fail({
      kind: "quota_exhausted",
      code: "quota_exhausted",
      message: `Coding plan quota exhausted for ${cliKind}. Waiting for the quota window to reset without switching billing modes.`,
      retryable: true,
      billingMode: "subscription_cli",
    });
  }
  const agent = input.discovery.find((item) => item.id === cliKind);
  if (!agent || agent.status === "not_found") {
    return fail({
      kind: "cli_unavailable",
      code: "cli_unavailable",
      message: `Coding plan "${cliKind}" is not found on this computer.`,
      retryable: false,
      billingMode: "subscription_cli",
    });
  }
  if (agent.status === "sign_in_required") {
    return fail({
      kind: "sign_in_required",
      code: "sign_in_required",
      message: `Coding plan "${cliKind}" is installed but not signed in on this computer.`,
      retryable: false,
      billingMode: "subscription_cli",
    });
  }
  const adapter = brainAdapterForCliKind(cliKind);
  if (input.registeredProviders && !input.registeredProviders.has(adapter)) {
    return fail({
      kind: "cli_unavailable",
      code: "cli_runner_unavailable",
      message: `Coding plan adapter "${adapter}" is not available to run "${target.modelId}".`,
      retryable: false,
      billingMode: "subscription_cli",
    });
  }
  return { ok: true, model: { provider: adapter, modelId: target.modelId } };
}

function resolveHostedTarget(
  target: ModelSlotTarget,
  input: BotModelResolutionInput,
): BotModelResolution {
  if (!input.hosted.configured) {
    return fail({
      kind: "billing_disabled",
      code: "hosted_not_configured",
      message: "Sigo Hosted model routing is not enabled on this environment.",
      retryable: false,
      billingMode: "hosted",
    });
  }
  if (input.hosted.circuitOpen) {
    return fail({
      kind: "circuit_open",
      code: "hosted_circuit_open",
      message:
        "Hosted model routing is temporarily paused by circuit breaker after repeated failures.",
      retryable: true,
      billingMode: "hosted",
    });
  }
  if (input.registeredProviders && !input.registeredProviders.has(target.provider)) {
    return fail({
      kind: "billing_disabled",
      code: "hosted_provider_unavailable",
      message: "No Sigo Hosted model provider is available on this environment.",
      retryable: false,
      billingMode: "hosted",
    });
  }
  return { ok: true, model: { provider: target.provider, modelId: target.modelId } };
}

/**
 * The single Bot model resolution (ADR-0057): map the Bot's selection, host runtime discovery,
 * saved credentials, and registered brain providers to a model reference, or a typed
 * `ModelAccessError`. Never falls back across billing modes and never to a scripted model.
 */
export function resolveBotModel(input: BotModelResolutionInput): BotModelResolution {
  if (!input.selection) {
    return fail({
      kind: "no_model",
      code: "no_model",
      message: "No Bot model is selected. Connect a coding plan or add an API key.",
      retryable: false,
    });
  }
  const target =
    input.slot === "routineCheap" ? input.selection.routineCheap : input.selection.brain;
  switch (target.mode) {
    case "byok_api":
    case "custom_https":
      return resolveCredentialTarget(target, input);
    case "subscription_cli":
      return resolveCodingPlanTarget(target, input);
    case "hosted":
      return resolveHostedTarget(target, input);
  }
}
