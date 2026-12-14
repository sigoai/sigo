import {
  LISTED_MODEL_PROVIDER_IDS,
  findCuratedModel,
  getModelProvider,
  getProviderEndpoint,
  type ByokProviderId,
  type CliSubscriptionKind,
  type CodingPlanReadiness,
  type ListedModelProviderId,
  type ModelCredentialSummary,
  type ProviderProbeErrorCode,
} from "../contract.ts";
import type { AddProviderStep } from "./add-provider-flow.ts";
import type { ReadinessTone } from "./readiness-copy.ts";
import { readinessLabel, readinessTone } from "./readiness-copy.ts";

export * from "./custom-endpoint-copy.ts";
export * from "./manage-provider-copy.ts";

export interface AddProviderCodingPlanMeta {
  readonly id: CliSubscriptionKind;
  readonly displayName: string;
  readonly description: string;
  readonly markId: "anthropic" | "openai" | "google";
}

/** Canonical Coding plan list metadata matching `DeskAddProvider` / `IOSAddProvider`. */
export const ADD_PROVIDER_CODING_PLANS: readonly AddProviderCodingPlanMeta[] = [
  {
    id: "claude-code",
    displayName: "Claude Code",
    description: "Claude Pro or Max plan",
    markId: "anthropic",
  },
  {
    id: "codex",
    displayName: "Codex",
    description: "ChatGPT Plus, Pro or Business plan",
    markId: "openai",
  },
  {
    id: "antigravity",
    displayName: "Antigravity",
    description: "Google AI plan",
    markId: "google",
  },
];

export type AddProviderMarkId = ByokProviderId;

export interface AddProviderListRowStatus {
  readonly label: string;
  readonly tone: ReadinessTone;
}

export type AddProviderListRow =
  | {
      readonly kind: "coding_plan";
      readonly id: CliSubscriptionKind;
      readonly name: string;
      readonly description: string;
      readonly markId: AddProviderMarkId;
      readonly status: AddProviderListRowStatus | null;
      readonly plan?: CodingPlanReadiness | undefined;
    }
  | {
      readonly kind: "api_key";
      readonly id: ListedModelProviderId;
      readonly name: string;
      readonly description: string;
      readonly markId: AddProviderMarkId;
      readonly status: AddProviderListRowStatus | null;
      readonly credential?: ModelCredentialSummary | undefined;
    }
  | {
      readonly kind: "custom";
      readonly id: "custom";
      readonly name: string;
      readonly description: string;
      readonly markId: "custom";
      readonly status: null;
    };

export interface AddProviderListGroup {
  readonly id: "coding_plans" | "api_keys" | "self_hosted";
  readonly label: string;
  readonly rows: readonly AddProviderListRow[];
}

function credentialListStatus(credential: ModelCredentialSummary): AddProviderListRowStatus {
  if (credential.status === "invalid_key") {
    return { label: "Key rejected", tone: "danger" };
  }
  if (credential.status === "out_of_credit") {
    return { label: "Out of credit", tone: "attention" };
  }
  return { label: "Connected", tone: "done" };
}

/** Build the three grouped provider sections for `DeskAddProvider` and `IOSAddProvider`. */
export function buildAddProviderListGroups(input: {
  readonly codingPlans: readonly CodingPlanReadiness[];
  readonly credentials: readonly ModelCredentialSummary[];
}): readonly AddProviderListGroup[] {
  const planById = new Map(input.codingPlans.map((plan) => [plan.codingPlan, plan]));
  const credByProvider = new Map(
    input.credentials
      .filter((cred) => cred.provider !== "custom")
      .map((cred) => [cred.provider, cred]),
  );

  const codingPlanRows: AddProviderListRow[] = [];
  for (const meta of ADD_PROVIDER_CODING_PLANS) {
    const plan = planById.get(meta.id);
    const status: AddProviderListRowStatus | null =
      plan && plan.readiness.state !== "not_found"
        ? {
            label: readinessLabel(plan.readiness),
            tone: readinessTone(plan.readiness.state),
          }
        : null;
    codingPlanRows.push({
      kind: "coding_plan",
      id: meta.id,
      name: meta.displayName,
      description: meta.description,
      markId: meta.markId,
      status,
      ...(plan !== undefined && { plan }),
    });
  }

  const apiKeyRows: AddProviderListRow[] = [];
  for (const providerId of LISTED_MODEL_PROVIDER_IDS) {
    const def = getModelProvider(providerId);
    const credential = credByProvider.get(providerId);
    apiKeyRows.push({
      kind: "api_key",
      id: providerId,
      name: def.displayName,
      description: def.description,
      markId: providerId,
      status: credential ? credentialListStatus(credential) : null,
      ...(credential !== undefined && { credential }),
    });
  }

  const customDef = getModelProvider("custom");
  const customRows: AddProviderListRow[] = [
    {
      kind: "custom",
      id: "custom",
      name: customDef.displayName,
      description: customDef.description,
      markId: "custom",
      status: null,
    },
  ];

  return [
    {
      id: "coding_plans",
      label: "Coding plans · use a subscription you already pay for",
      rows: codingPlanRows,
    },
    {
      id: "api_keys",
      label: "API keys · your provider bills you per token",
      rows: apiKeyRows,
    },
    {
      id: "self_hosted",
      label: "Self-hosted",
      rows: customRows,
    },
  ];
}

export const PROVIDER_CONSOLE_NAME: Readonly<Record<ListedModelProviderId, string>> = {
  anthropic: "Anthropic Console",
  openai: "OpenAI dashboard",
  google: "Google AI Studio",
  openrouter: "OpenRouter dashboard",
  deepseek: "DeepSeek platform",
  kimi: "Moonshot AI console",
};

const PROVIDER_SPEND_TIP: Readonly<Record<ListedModelProviderId, string>> = {
  anthropic: "A monthly limit in the Anthropic Console caps what a busy Bot can spend.",
  openai: "A monthly budget in OpenAI billing caps what a busy Bot can spend.",
  google: "A budget alert in Google Cloud billing caps what a busy Bot can spend.",
  openrouter: "A credit limit on your OpenRouter key caps what a busy Bot can spend.",
  deepseek: "Prepaid balance on DeepSeek naturally caps what a busy Bot can spend.",
  kimi: "Prepaid balance on Moonshot AI naturally caps what a busy Bot can spend.",
};

export function hostOf(url: string | undefined, fallback: string): string {
  if (!url) return fallback;
  try {
    return new URL(url).host;
  } catch {
    // Non-URL strings fall back to the caller's safe display label.
    return fallback;
  }
}

/** Return the indefinite article (`"an"` or `"a"`) for a provider display name. */
export function providerIndefiniteArticle(providerId: ListedModelProviderId): "a" | "an" {
  return providerId === "anthropic" || providerId === "openai" || providerId === "openrouter"
    ? "an"
    : "a";
}

/** Dialog/sheet header title for the current step and provider. */
export function addProviderStepTitle(
  step: AddProviderStep,
  providerId: ByokProviderId | null,
  mode: "connect" | "replace" = "connect",
  customDisplayName?: string,
): string {
  if (step === "list") return "Add provider";
  if (step === "connect-custom") return "Custom endpoint";
  const providerName =
    providerId && providerId !== "custom"
      ? getModelProvider(providerId).displayName
      : (customDisplayName ?? "Custom endpoint");
  if (step === "done") return `${providerName} connected`;
  if (step === "manage") return providerName;
  if (step === "disconnect") return `Disconnect ${providerName}?`;
  if (step === "replace" || mode === "replace") return `Replace ${providerName} key`;
  return `Connect ${providerName}`;
}

export interface AddProviderFlowCopy {
  readonly listLead: string;
  readonly connectLead: string;
  readonly replaceLead: string;
  readonly endpointHost: string;
  readonly keyHost: string;
  readonly keyUrl: string | undefined;
  readonly getKeyLinkLabel: string;
  readonly storageFootnote: string;
  readonly verifyingStatus: string;
  readonly connectedSummary: string;
  readonly modelRowTitle: string;
  readonly modelRowSubtitle: string;
}

/** Build localized English UI copy for the Add provider connect and connected screens (Decision 0132). */
export function addProviderFlowCopy(input: {
  readonly providerId: ByokProviderId;
  readonly computerName: string;
  readonly botName?: string | undefined;
  readonly modelId?: string | undefined;
  readonly modelDisplayName?: string | undefined;
  readonly customDisplayName?: string | undefined;
  readonly customBaseUrl?: string | undefined;
}): AddProviderFlowCopy {
  const provider = getModelProvider(input.providerId);
  const isCustom = input.providerId === "custom";
  const displayName = isCustom
    ? (input.customDisplayName ?? hostOf(input.customBaseUrl, provider.displayName))
    : provider.displayName;
  const endpointHost = isCustom
    ? hostOf(input.customBaseUrl, displayName)
    : (getProviderEndpoint(input.providerId)?.host ?? "the provider");
  const keyHost = hostOf(provider.keyUrl, endpointHost);
  const curatedModel = isCustom
    ? undefined
    : (findCuratedModel(input.providerId, input.modelId ?? provider.recommendedModel) ??
      provider.models[0]);
  const modelDisplayName =
    input.modelDisplayName ??
    curatedModel?.displayName ??
    input.modelId ??
    provider.recommendedModel;

  const rawDesc = curatedModel?.description ?? "Tool-capable model for Bots.";
  const lowerFirstDesc =
    rawDesc.length > 0 ? `${rawDesc[0]?.toLowerCase() ?? ""}${rawDesc.slice(1)}` : rawDesc;
  const modelRowSubtitle = curatedModel?.recommended ? `Recommended: ${lowerFirstDesc}` : rawDesc;
  const spendTip = isCustom ? "" : ` ${PROVIDER_SPEND_TIP[input.providerId]}`;

  return {
    listLead: `Connect a model on ${input.computerName}. Bots on that computer can use it right away.`,
    connectLead: isCustom
      ? `Paste an API key for ${displayName}. Sigo checks it with ${endpointHost} before saving.`
      : `Paste an API key from your ${PROVIDER_CONSOLE_NAME[input.providerId]}. Sigo checks it with ${provider.displayName} before saving.`,
    replaceLead: "Paste the new key. Your current key keeps working until the new one passes.",
    endpointHost,
    keyHost,
    keyUrl: provider.keyUrl,
    getKeyLinkLabel: `Get an API key on ${keyHost}`,
    storageFootnote: `Keys stay encrypted on ${input.computerName} and are only sent to ${endpointHost}; Sigo's servers never see them.${spendTip}`,
    verifyingStatus: `${input.computerName} is sending a one-token test to ${endpointHost}…`,
    connectedSummary: input.botName
      ? `The key works on ${input.computerName}. ${input.botName} now thinks with ${modelDisplayName}.`
      : `The key works on ${input.computerName}. Bots on that computer can use it right away.`,
    modelRowTitle: input.botName ? `Model for ${input.botName}` : "Default model",
    modelRowSubtitle,
  };
}

export type ProviderProbeErrorAction =
  | { readonly kind: "open_url"; readonly label: string; readonly url: string }
  | { readonly kind: "retry"; readonly label: string }
  | { readonly kind: "pick_model"; readonly label: string };

export interface ProviderProbeErrorPresentation {
  readonly tone: "danger" | "attention";
  readonly outlineInput: boolean;
  readonly title: string;
  readonly body: string;
  readonly action: ProviderProbeErrorAction | null;
}

/** Map a normalized probe failure code to Decision 0132 single-line helper text and action. */
export function getProviderProbeErrorPresentation(input: {
  readonly errorCode: ProviderProbeErrorCode;
  readonly providerId: ByokProviderId;
  readonly modelDisplayName: string;
  readonly computerName: string;
  readonly customDisplayName?: string | undefined;
  readonly customBaseUrl?: string | undefined;
}): ProviderProbeErrorPresentation {
  const provider = getModelProvider(input.providerId);
  const isCustom = input.providerId === "custom";
  const displayName = isCustom
    ? (input.customDisplayName ?? hostOf(input.customBaseUrl, provider.displayName))
    : provider.displayName;
  const endpointHost = isCustom
    ? hostOf(input.customBaseUrl, displayName)
    : (getProviderEndpoint(input.providerId)?.host ?? "the provider");
  const keyUrl = provider.keyUrl ?? (isCustom ? undefined : `https://${endpointHost}`);
  const usageUrl = provider.usageUrl ?? keyUrl;

  switch (input.errorCode) {
    case "invalid_key":
      return {
        tone: "danger",
        outlineInput: true,
        title: `${displayName} didn't accept this key`,
        body: "Check that you copied all of it, or create a new one.",
        action: keyUrl ? { kind: "open_url", label: "Open console", url: keyUrl } : null,
      };
    case "out_of_credit":
      return {
        tone: "attention",
        outlineInput: false,
        title: "This key has no credit left",
        body: isCustom
          ? "The endpoint reported no credit left. Check billing on your gateway, then try again."
          : `The key is valid, but the ${displayName} account behind it is out of credit. Add credit, then try again.`,
        action: usageUrl ? { kind: "open_url", label: "Add credit", url: usageUrl } : null,
      };
    case "rate_limited":
      return {
        tone: "attention",
        outlineInput: false,
        title: `${displayName} is busy with this key`,
        body: "It is rate-limiting requests right now. Try again in a minute; nothing was saved.",
        action: { kind: "retry", label: "Try again" },
      };
    case "model_unavailable":
      return {
        tone: "attention",
        outlineInput: false,
        title: isCustom
          ? `${displayName} doesn't serve ${input.modelDisplayName || "this model"}`
          : `This key can't use ${input.modelDisplayName}`,
        body: isCustom
          ? "Verify that this model is available on your server."
          : `Your ${displayName} account may need a higher usage tier. Connect anyway and pick another model, or raise your tier.`,
        action: isCustom ? null : { kind: "pick_model", label: "Pick a model" },
      };
    case "tool_unsupported":
      return {
        tone: "attention",
        outlineInput: false,
        title: `${input.modelDisplayName || "This model"} answered without calling tools`,
        body: "Bots need tool calls to work. This usually means a proxy in between strips them. Use a direct key or another model.",
        action: null,
      };
    case "network_error":
      return {
        tone: "attention",
        outlineInput: false,
        title: `Couldn't reach ${endpointHost}`,
        body: `${input.computerName} had no answer within 30 seconds. Check its network, VPN or proxy, then try again.`,
        action: { kind: "retry", label: "Try again" },
      };
  }
}
