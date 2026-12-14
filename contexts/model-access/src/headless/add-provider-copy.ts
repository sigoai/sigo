import {
  LISTED_MODEL_PROVIDER_IDS,
  codingPlanTarget,
  findCuratedModel,
  getCredentialDisplayName,
  getModelProvider,
  getProviderEndpoint,
  type ByokProviderId,
  type CliSubscriptionKind,
  type CodingPlanReadiness,
  type CredentialBalanceResult,
  type ListedModelProviderId,
  type ModelCredentialSummary,
  type ModelSlotConfig,
  type ModelSlotTarget,
  type ProviderProbeErrorCode,
} from "../contract.ts";
import type { AddProviderStep, CustomModelDiscoveryStatus } from "./add-provider-flow.ts";
import type { ReadinessTone } from "./readiness-copy.ts";
import { readinessLabel, readinessTone } from "./readiness-copy.ts";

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

const PROVIDER_CONSOLE_NAME: Readonly<Record<ListedModelProviderId, string>> = {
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

function hostOf(url: string | undefined, fallback: string): string {
  if (!url) return fallback;
  try {
    return new URL(url).host;
  } catch {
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
  providerId: ListedModelProviderId | null,
  mode: "connect" | "replace" = "connect",
  customDisplayName?: string,
): string {
  if (step === "list") return "Add provider";
  if (step === "connect-custom") return "Custom endpoint";
  const providerName = providerId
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
  readonly providerId: ListedModelProviderId;
  readonly computerName: string;
  readonly botName?: string | undefined;
  readonly modelId?: string | undefined;
  readonly modelDisplayName?: string | undefined;
}): AddProviderFlowCopy {
  const provider = getModelProvider(input.providerId);
  const endpointHost = getProviderEndpoint(input.providerId)?.host ?? "the provider";
  const keyHost = hostOf(provider.keyUrl, endpointHost);
  const curatedModel =
    findCuratedModel(input.providerId, input.modelId ?? provider.recommendedModel) ??
    provider.models[0];
  const modelDisplayName =
    input.modelDisplayName ?? curatedModel?.displayName ?? provider.recommendedModel;

  const rawDesc = curatedModel?.description ?? "Tool-capable model for Bots.";
  const lowerFirstDesc =
    rawDesc.length > 0 ? `${rawDesc[0]?.toLowerCase() ?? ""}${rawDesc.slice(1)}` : rawDesc;
  const modelRowSubtitle = curatedModel?.recommended ? `Recommended: ${lowerFirstDesc}` : rawDesc;

  return {
    listLead: `Connect a model on ${input.computerName}. Bots on that computer can use it right away.`,
    connectLead: `Paste an API key from your ${PROVIDER_CONSOLE_NAME[input.providerId]}. Sigo checks it with ${provider.displayName} before saving.`,
    replaceLead: "Paste the new key. Your current key keeps working until the new one passes.",
    endpointHost,
    keyHost,
    keyUrl: provider.keyUrl,
    getKeyLinkLabel: `Get an API key on ${keyHost}`,
    storageFootnote: `Keys stay encrypted on ${input.computerName} and are only sent to ${endpointHost}; Sigo's servers never see them. ${PROVIDER_SPEND_TIP[input.providerId]}`,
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
  readonly providerId: ListedModelProviderId;
  readonly modelDisplayName: string;
  readonly computerName: string;
}): ProviderProbeErrorPresentation {
  const provider = getModelProvider(input.providerId);
  const endpointHost = getProviderEndpoint(input.providerId)?.host ?? "the provider";
  const keyUrl = provider.keyUrl ?? `https://${endpointHost}`;
  const usageUrl = provider.usageUrl ?? keyUrl;

  switch (input.errorCode) {
    case "invalid_key":
      return {
        tone: "danger",
        outlineInput: true,
        title: `${provider.displayName} didn't accept this key`,
        body: "Check that you copied all of it, or create a new one.",
        action: { kind: "open_url", label: "Open console", url: keyUrl },
      };
    case "out_of_credit":
      return {
        tone: "attention",
        outlineInput: false,
        title: "This key has no credit left",
        body: `The key is valid, but the ${provider.displayName} account behind it is out of credit. Add credit, then try again.`,
        action: { kind: "open_url", label: "Add credit", url: usageUrl },
      };
    case "rate_limited":
      return {
        tone: "attention",
        outlineInput: false,
        title: `${provider.displayName} is busy with this key`,
        body: "It is rate-limiting requests right now. Try again in a minute; nothing was saved.",
        action: { kind: "retry", label: "Try again" },
      };
    case "model_unavailable":
      return {
        tone: "attention",
        outlineInput: false,
        title: `This key can't use ${input.modelDisplayName}`,
        body: `Your ${provider.displayName} account may need a higher usage tier. Connect anyway and pick another model, or raise your tier.`,
        action: { kind: "pick_model", label: "Pick a model" },
      };
    case "tool_unsupported":
      return {
        tone: "attention",
        outlineInput: false,
        title: `${input.modelDisplayName} answered without calling tools`,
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

// Custom endpoint (SIGO-806)

/** Static copy for the `DeskAddProvider` `step=custom` screen (Decision 0132). */
export const CUSTOM_ENDPOINT_COPY = {
  lead: "Any server that speaks the OpenAI or Anthropic API, such as Ollama, LM Studio, vLLM or a company gateway. The model must support tool calls.",
  baseUrlLabel: "Base URL",
  baseUrlPlaceholder: "https://llm.internal.example.com/v1",
  protocolLabel: "Speaks",
  openAiOption: "OpenAI API",
  anthropicOption: "Anthropic API",
  apiKeyLabel: "API key",
  apiKeyOptional: "· optional",
  apiKeyPlaceholder: "Paste your key (optional)",
  modelLabel: "Model",
  manualModelPlaceholder: "Enter a model ID (for example qwen2.5-coder:32b)",
  manualFallbackNote: "Couldn't load a model list from this endpoint. Enter a model ID manually.",
} as const;

/** Build the muted suffix shown beside the `Model` label in the Custom endpoint step. */
export function customEndpointModelCountLabel(
  status: CustomModelDiscoveryStatus,
  modelCount: number,
): string | null {
  if (status === "loading") return "· loading…";
  if (status === "loaded" && modelCount > 0) return `· ${modelCount} found`;
  if (status === "error" || (status === "loaded" && modelCount === 0)) return "· enter manually";
  return null;
}

export interface CustomEndpointErrorPresentation {
  readonly tone: "danger" | "attention";
  readonly outlineBaseUrl: boolean;
  readonly outlineApiKey: boolean;
  readonly title: string;
  readonly body: string;
}

/** Map a custom endpoint verification or SSRF error code to a single-line Decision 0132 alert. */
export function getCustomEndpointErrorPresentation(input: {
  readonly errorCode: string;
  readonly message?: string | null | undefined;
  readonly modelId: string;
  readonly baseUrl: string;
  readonly computerName: string;
}): CustomEndpointErrorPresentation {
  const endpointHost = hostOf(input.baseUrl, "this endpoint");
  const modelLabel = input.modelId || "This model";

  switch (input.errorCode) {
    case "https_required":
      return {
        tone: "danger",
        outlineBaseUrl: true,
        outlineApiKey: false,
        title: "Custom endpoints must use HTTPS",
        body: "Plain HTTP URLs are rejected. Use an https:// endpoint URL.",
      };
    case "invalid_endpoint_url":
    case "invalid_endpoint_host":
    case "endpoint_userinfo_forbidden":
      return {
        tone: "danger",
        outlineBaseUrl: true,
        outlineApiKey: false,
        title: "Check the Base URL",
        body: input.message ?? "Enter a valid HTTPS endpoint URL without embedded credentials.",
      };
    case "private_ip_rejected":
    case "private_endpoint_rejected":
    case "endpoint_redirect_rejected":
      return {
        tone: "danger",
        outlineBaseUrl: true,
        outlineApiKey: false,
        title: "This endpoint address isn't allowed",
        body:
          input.message ??
          "Custom endpoints must resolve to a public HTTPS host and must not redirect.",
      };
    case "invalid_key":
      return {
        tone: "danger",
        outlineBaseUrl: false,
        outlineApiKey: true,
        title: `${endpointHost} didn't accept this key`,
        body: "Check your API key, or leave it blank if this server doesn't require authentication.",
      };
    case "tool_unsupported":
      return {
        tone: "attention",
        outlineBaseUrl: false,
        outlineApiKey: false,
        title: `${modelLabel} answered without calling tools`,
        body: "Bots need tool calls to work. Choose another model on this endpoint that supports tool calling.",
      };
    case "model_unavailable":
      return {
        tone: "attention",
        outlineBaseUrl: false,
        outlineApiKey: false,
        title: `${endpointHost} doesn't serve ${modelLabel}`,
        body: "Pick a different model from the list or verify the model ID on your server.",
      };
    case "rate_limited":
      return {
        tone: "attention",
        outlineBaseUrl: false,
        outlineApiKey: false,
        title: `${endpointHost} is rate-limiting requests`,
        body: "Try again in a moment; nothing was saved.",
      };
    case "out_of_credit":
      return {
        tone: "attention",
        outlineBaseUrl: false,
        outlineApiKey: false,
        title: "This endpoint reported no credit left",
        body: "Check billing on your gateway, then try again.",
      };
    default:
      return {
        tone: "attention",
        outlineBaseUrl: false,
        outlineApiKey: false,
        title: `Couldn't reach ${endpointHost}`,
        body: `${input.computerName} got no valid response. Check the URL, API format, and network, then try again.`,
      };
  }
}

// ---- Manage, Disconnect, and Models page headless helpers (SIGO-805, shared with Mobile SIGO-809) ----

/** Format a credential verification timestamp as concise relative time (`just now`, `2 min ago`). */
export function formatRelativeCheckTime(
  timestamp: number | null,
  now: number = Date.now(),
): string {
  if (timestamp === null) return "never";
  const elapsedMs = Math.max(0, now - timestamp);
  const minutes = Math.floor(elapsedMs / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "1 day ago" : `${days} days ago`;
}

/** Join Bot names with natural English conjunction (`Iris`, `Iris and Atlas`, `Iris, Atlas and Nova`). */
export function formatBotNameListAnd(botNames: readonly string[]): string {
  if (botNames.length === 0) return "";
  if (botNames.length === 1) return botNames[0] ?? "";
  if (botNames.length === 2) return `${botNames[0]} and ${botNames[1]}`;
  return `${botNames.slice(0, -1).join(", ")} and ${botNames[botNames.length - 1]}`;
}

export interface CredentialStatusLine {
  readonly label: string;
  readonly tone: "done" | "attention" | "danger";
}

/** Format the secondary status line for a credential row on `DeskModels` / `IOSModels`. */
export function formatCredentialStatusLine(
  credential: ModelCredentialSummary,
  options?: {
    readonly balanceFormatted?: string | undefined;
    readonly now?: number | undefined;
  },
): CredentialStatusLine {
  const masked = credential.keyLast4 ? `••••${credential.keyLast4}` : "";
  const rel =
    credential.checkedAt !== null
      ? formatRelativeCheckTime(credential.checkedAt, options?.now)
      : null;

  if (credential.status === "invalid_key") {
    const parts = [rel ? `Key rejected ${rel}` : "Key rejected"];
    if (masked) parts.push(masked);
    return {
      label: parts.join(" · "),
      tone: "danger",
    };
  }
  if (credential.status === "out_of_credit") {
    return {
      label: masked ? `Out of credit · ${masked}` : "Out of credit",
      tone: "attention",
    };
  }
  if (options?.balanceFormatted) {
    const parts = ["Working"];
    if (masked) parts.push(masked);
    parts.push(options.balanceFormatted);
    return {
      label: parts.join(" · "),
      tone: "done",
    };
  }
  if (rel) {
    const parts = ["Working"];
    if (masked) parts.push(masked);
    parts.push(`checked ${rel}`);
    return {
      label: parts.join(" · "),
      tone: "done",
    };
  }
  return {
    label: masked ? `Working · ${masked}` : "Working",
    tone: "done",
  };
}

export interface ManageCredentialFactRow {
  readonly label: string;
  readonly value: string;
  readonly dotTone?: "done" | "attention" | "danger" | undefined;
  readonly mono?: boolean | undefined;
  readonly linkLabel?: string | undefined;
  readonly linkUrl?: string | undefined;
}

/** Build the ordered fact rows for `DeskAddProvider` / `IOSAddProvider` `step=manage`. */
export function buildManageCredentialFacts(input: {
  readonly credential: ModelCredentialSummary;
  readonly computerName: string;
  readonly usedByBotNames: readonly string[];
  readonly balance?: CredentialBalanceResult | undefined;
  readonly balanceLoading?: boolean | undefined;
  readonly now?: number | undefined;
}): readonly ManageCredentialFactRow[] {
  const { credential, computerName, usedByBotNames, balance, balanceLoading, now } = input;
  const isListed = credential.provider !== "custom";
  const providerDef = getModelProvider(credential.provider);
  const endpointHost = isListed
    ? (getProviderEndpoint(credential.provider, credential.region)?.host ?? "the provider")
    : hostOf(credential.baseUrl, getCredentialDisplayName(credential));

  const rel =
    credential.checkedAt !== null ? formatRelativeCheckTime(credential.checkedAt, now) : null;
  let statusValue: string;
  let statusTone: "done" | "attention" | "danger";
  if (credential.status === "invalid_key") {
    statusValue = rel ? `Key rejected · checked ${rel}` : "Key rejected";
    statusTone = "danger";
  } else if (credential.status === "out_of_credit") {
    statusValue = rel ? `Out of credit · checked ${rel}` : "Out of credit";
    statusTone = "attention";
  } else {
    statusValue = rel ? `Working · checked ${rel}` : "Working";
    statusTone = "done";
  }

  const keyDisplay = credential.keyLast4 ? `••••${credential.keyLast4}` : "No key";
  const usedByDisplay = usedByBotNames.length > 0 ? usedByBotNames.join(", ") : "No Bots";

  const rows: ManageCredentialFactRow[] = [
    { label: "Status", value: statusValue, dotTone: statusTone },
    { label: "API key", value: keyDisplay, mono: true },
    { label: "Saved on", value: `${computerName} · encrypted` },
    { label: "Sent only to", value: endpointHost },
    { label: "Used by", value: usedByDisplay },
  ];

  if (isListed && providerDef.supportsBalance) {
    const balanceValue = balanceLoading
      ? "Checking…"
      : balance?.status === "available" && balance.formatted
        ? balance.formatted
        : "Unavailable";
    rows.push({
      label: "Balance",
      value: balanceValue,
      ...(providerDef.usageUrl !== undefined && {
        linkLabel: "Add credit",
        linkUrl: providerDef.usageUrl,
      }),
    });
  } else if (isListed) {
    rows.push({
      label: "Spending",
      value: `Shown in ${PROVIDER_CONSOLE_NAME[credential.provider]}`,
      ...(providerDef.usageUrl !== undefined && {
        linkLabel: "Check usage",
        linkUrl: providerDef.usageUrl,
      }),
    });
  }

  return rows;
}

export interface DisconnectCopy {
  readonly lead: string;
  readonly selectLabel: string | null;
  readonly confirmLabel: string;
}

/** Build lead, picker label, and destructive confirm label for `step=disconnect`. */
export function buildDisconnectCopy(input: {
  readonly providerName: string;
  readonly computerName: string;
  readonly affectedBotNames: readonly string[];
}): DisconnectCopy {
  const { providerName, computerName, affectedBotNames } = input;
  const confirmLabel = `Disconnect ${providerName}`;
  if (affectedBotNames.length === 0) {
    return {
      lead: `The key is deleted from ${computerName}. No Bots currently use it.`,
      selectLabel: null,
      confirmLabel,
    };
  }
  const names = formatBotNameListAnd(affectedBotNames);
  const singular = affectedBotNames.length === 1;
  return {
    lead: `The key is deleted from ${computerName}. ${names} ${singular ? "uses" : "use"} it; choose what ${singular ? "it thinks" : "they think"} with instead.`,
    selectLabel: `Switch ${names} to`,
    confirmLabel,
  };
}

export interface ReplacementModelOption {
  readonly key: string;
  readonly label: string;
  readonly tone: ReadinessTone;
  readonly target: ModelSlotTarget;
}

/** Build valid replacement model choices for Bots affected by disconnecting a credential. */
export function buildReplacementModelOptions(input: {
  readonly codingPlans: readonly CodingPlanReadiness[];
  readonly credentials: readonly ModelCredentialSummary[];
  readonly excludeCredentialId: string;
  readonly botModels?: readonly ModelSlotConfig[] | undefined;
}): readonly ReplacementModelOption[] {
  const options: ReplacementModelOption[] = [];

  for (const plan of input.codingPlans) {
    if (plan.readiness.state === "not_found") continue;
    options.push({
      key: `plan:${plan.codingPlan}`,
      label: `${plan.displayName} · coding plan`,
      tone: readinessTone(plan.readiness.state),
      target: codingPlanTarget(plan.codingPlan),
    });
  }

  for (const cred of input.credentials) {
    if (cred.id === input.excludeCredentialId) continue;
    if (cred.status === "invalid_key") continue;
    const providerDef = getModelProvider(cred.provider);
    const slotModelId = input.botModels?.find(
      (slot) => slot.brain.credentialId === cred.id && slot.brain.modelId.trim().length > 0,
    )?.brain.modelId;
    const modelId = providerDef.recommendedModel || slotModelId || "";
    if (!modelId) continue;
    const modelLabel =
      cred.provider === "custom"
        ? modelId
        : (findCuratedModel(cred.provider, modelId)?.displayName ?? modelId);
    const providerName = getCredentialDisplayName(cred);
    options.push({
      key: `cred:${cred.id}`,
      label: `${providerName} · ${modelLabel}`,
      tone: cred.status === "out_of_credit" ? "attention" : "done",
      target: {
        mode: cred.mode,
        provider: cred.provider,
        modelId,
        credentialId: cred.id,
      },
    });
  }

  return options;
}

export type ModelsPageQuickPick =
  | {
      readonly kind: "coding_plan";
      readonly id: CliSubscriptionKind;
      readonly label: string;
      readonly markId: AddProviderMarkId;
    }
  | {
      readonly kind: "api_key";
      readonly id: ListedModelProviderId;
      readonly label: string;
      readonly markId: AddProviderMarkId;
    };

/** Four quick-start chips shown in `DeskModels` / `IOSModels` empty state (Decision 0132). */
export const MODELS_PAGE_QUICK_PICKS: readonly ModelsPageQuickPick[] = [
  { kind: "coding_plan", id: "claude-code", label: "Claude Code", markId: "anthropic" },
  { kind: "coding_plan", id: "codex", label: "Codex", markId: "openai" },
  { kind: "api_key", id: "anthropic", label: "Anthropic key", markId: "anthropic" },
  { kind: "api_key", id: "openrouter", label: "OpenRouter key", markId: "openrouter" },
];
