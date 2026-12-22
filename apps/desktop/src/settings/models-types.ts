import { isJsonRecord } from "../platform/json-record.ts";

export interface ModelCredentialSummaryData {
  readonly id: string;
  readonly environmentId: string;
  readonly provider: string;
  readonly mode: string;
  readonly baseUrl: string;
  readonly keyLast4: string;
  readonly status: string;
  readonly checkedAt: number | null;
  readonly region: string;
  readonly protocol: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface DetectedCliAgentData {
  readonly id: string;
  readonly binary: string;
  readonly displayName: string;
  readonly detected: boolean;
  readonly status: string;
  readonly executablePath: string;
  readonly version: string;
}

export interface CodingPlanReadinessData {
  readonly codingPlan: string;
  readonly displayName: string;
  readonly state: string;
  readonly credentialId: string;
  readonly checkedAt: number | null;
}

export interface ModelSlotTargetData {
  readonly mode: string;
  readonly provider: string;
  readonly modelId: string;
  readonly credentialId: string;
  readonly cliKind: string;
  readonly effort: string;
}

export interface ModelSlotConfigData {
  readonly botId: string;
  readonly brain: ModelSlotTargetData | null;
  readonly routineCheap: ModelSlotTargetData | null;
  readonly updatedAt: number;
}

export interface QuotaWindowStateData {
  readonly subscriptionKey: string;
  readonly environmentId: string;
  readonly status: string;
  readonly resetsAt: number | null;
  readonly queuedCount: number;
}

export interface ModelAccessOverviewData {
  readonly environmentId: string;
  readonly credentials: readonly ModelCredentialSummaryData[];
  readonly detectedClis: readonly DetectedCliAgentData[];
  readonly codingPlans: readonly CodingPlanReadinessData[];
  readonly botModels: readonly ModelSlotConfigData[];
  readonly quotaWindows: readonly QuotaWindowStateData[];
}

export interface ModelCredentialBalanceData {
  readonly credentialId: string;
  readonly provider: string;
  readonly status: string;
  readonly formatted: string;
}

export interface ModelsComputerOverviewEntry {
  readonly environmentId: string;
  readonly name: string;
  readonly isLocal: boolean;
  readonly online: boolean;
  readonly overview?: ModelAccessOverviewData;
  readonly balances?: Readonly<Record<string, ModelCredentialBalanceData>>;
}

export type AddProviderStep =
  | "list"
  | "connect"
  | "verifying"
  | "failed"
  | "connected"
  | "custom"
  | "manage"
  | "replace"
  | "disconnect";

export type AddProviderErrorCode =
  | "invalidKey"
  | "outOfCredit"
  | "rateLimited"
  | "modelUnavailable"
  | "toolUnsupported"
  | "network";

export interface ProviderMeta {
  readonly id: string;
  readonly name: string;
  readonly host: string;
  readonly keyHost: string;
  readonly defaultModel: string;
  readonly defaultModelLabel: string;
  readonly consoleUrl: string;
}

export const BYOK_PROVIDERS: readonly ProviderMeta[] = [
  {
    id: "anthropic",
    name: "Anthropic",
    host: "api.anthropic.com",
    keyHost: "console.anthropic.com",
    defaultModel: "claude-sonnet-4-5",
    defaultModelLabel: "Claude Sonnet 5.5",
    consoleUrl: "https://console.anthropic.com/settings/keys",
  },
  {
    id: "openai",
    name: "OpenAI",
    host: "api.openai.com",
    keyHost: "platform.openai.com",
    defaultModel: "gpt-4.1",
    defaultModelLabel: "GPT-4.1",
    consoleUrl: "https://platform.openai.com/api-keys",
  },
  {
    id: "gemini",
    name: "Google Gemini",
    host: "generativelanguage.googleapis.com",
    keyHost: "aistudio.google.com",
    defaultModel: "gemini-2.5-pro",
    defaultModelLabel: "Gemini 2.5 Pro",
    consoleUrl: "https://aistudio.google.com/apikey",
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    host: "openrouter.ai",
    keyHost: "openrouter.ai/keys",
    defaultModel: "anthropic/claude-sonnet-4",
    defaultModelLabel: "Claude Sonnet via OpenRouter",
    consoleUrl: "https://openrouter.ai/keys",
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    host: "api.deepseek.com",
    keyHost: "platform.deepseek.com",
    defaultModel: "deepseek-chat",
    defaultModelLabel: "DeepSeek V4",
    consoleUrl: "https://platform.deepseek.com/api_keys",
  },
  {
    id: "kimi",
    name: "Kimi",
    host: "api.moonshot.ai",
    keyHost: "platform.moonshot.ai",
    defaultModel: "kimi-k2",
    defaultModelLabel: "Kimi K3",
    consoleUrl: "https://platform.moonshot.ai/console/api-keys",
  },
];

export const CODING_PLAN_CATALOG = [
  { id: "claude-code", name: "Claude Code" },
  { id: "codex", name: "Codex" },
  { id: "antigravity", name: "Antigravity" },
] as const;

export function getProviderMeta(providerId: string): ProviderMeta {
  const found = BYOK_PROVIDERS.find((p) => p.id === providerId);
  if (found) return found;
  return {
    id: providerId || "custom",
    name: providerId === "custom" ? "Your own server" : providerId || "Provider",
    host: "your server",
    keyHost: "your provider",
    defaultModel: "default",
    defaultModelLabel: "Default model",
    consoleUrl: "",
  };
}

export function detectKeyProviderMismatch(
  selectedProvider: string,
  rawKey: string,
): ProviderMeta | undefined {
  const trimmed = rawKey.trim();
  if (trimmed.length < 6) return undefined;
  let detected: string | undefined;
  if (trimmed.startsWith("sk-or-v1-")) detected = "openrouter";
  else if (trimmed.startsWith("sk-ant-")) detected = "anthropic";
  else if (trimmed.startsWith("AIza")) detected = "gemini";
  else if (trimmed.startsWith("sk-proj-")) detected = "openai";
  if (!detected || detected === selectedProvider) return undefined;
  return getProviderMeta(detected);
}

export interface ProviderErrorCopy {
  readonly title: string;
  readonly help: string;
  /** Only a rejected key is wrong. The rest can pass on another try. */
  readonly tone: "attention" | "danger";
  /** Opens the provider's console. */
  readonly action?: string;
}

export function formatErrorCopy(
  error: AddProviderErrorCode,
  provider: ProviderMeta,
  computerName: string,
): ProviderErrorCopy {
  const site = `${provider.name} Console`;
  switch (error) {
    case "outOfCredit":
      return {
        title: "This key has no credit left",
        help: `Add credit in ${site}, then try again`,
        tone: "attention",
        action: "Add credit",
      };
    case "rateLimited":
      return {
        title: `${provider.name} is busy`,
        help: "Try again in a minute. Nothing was saved",
        tone: "attention",
      };
    case "modelUnavailable":
      return {
        title: `This key can't use ${provider.defaultModelLabel}`,
        help: "Raise your usage tier, then try again",
        tone: "attention",
        action: `Open ${site}`,
      };
    case "toolUnsupported":
      return {
        title: "The model answered but can't call tools",
        help: "Bots need that. A proxy in between may remove it",
        tone: "attention",
      };
    case "network":
      return {
        title: `Couldn't reach ${provider.host}`,
        help: `Check the network, VPN or proxy on ${computerName}`,
        tone: "attention",
      };
    default:
      return {
        title: `${provider.name} didn't accept this key`,
        help: "Check that you copied all of it",
        tone: "danger",
        action: `Open ${site}`,
      };
  }
}

export function mapRpcErrorToCode(message: string): AddProviderErrorCode {
  const lower = message.toLowerCase();
  if (lower.includes("credit") || lower.includes("quota") || lower.includes("billing")) {
    return "outOfCredit";
  }
  if (lower.includes("rate") || lower.includes("429") || lower.includes("busy")) {
    return "rateLimited";
  }
  if (lower.includes("model") && lower.includes("unavailable")) return "modelUnavailable";
  if (lower.includes("tool")) return "toolUnsupported";
  if (lower.includes("timeout") || lower.includes("network") || lower.includes("connect")) {
    return "network";
  }
  return "invalidKey";
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function parseSlotTarget(value: unknown): ModelSlotTargetData | null {
  if (!isJsonRecord(value)) return null;
  return {
    mode: asString(value["mode"]),
    provider: asString(value["provider"]),
    modelId: asString(value["modelId"]),
    credentialId: asString(value["credentialId"]),
    cliKind: asString(value["cliKind"]),
    effort: asString(value["effort"]),
  };
}

export function parseCredentialBalanceJson(raw: string): ModelCredentialBalanceData | null {
  const parsed: unknown = JSON.parse(raw);
  if (!isJsonRecord(parsed)) return null;
  const status = asString(parsed["status"]);
  if (!status) return null;
  return {
    credentialId: asString(parsed["credentialId"]),
    provider: asString(parsed["provider"]),
    status,
    formatted: asString(parsed["formatted"]),
  };
}

export function parseOverviewJson(raw: string): ModelAccessOverviewData {
  const parsed: unknown = JSON.parse(raw);
  const root = isJsonRecord(parsed) ? parsed : {};
  const credentials = Array.isArray(root["credentials"])
    ? root["credentials"].filter(isJsonRecord).map((c) => ({
        id: asString(c["id"]),
        environmentId: asString(c["environmentId"]),
        provider: asString(c["provider"]),
        mode: asString(c["mode"], "api_key"),
        baseUrl: asString(c["baseUrl"]),
        keyLast4: asString(c["keyLast4"]),
        status: asString(c["status"], "working"),
        checkedAt: typeof c["checkedAt"] === "number" ? c["checkedAt"] : null,
        region: asString(c["region"]),
        protocol: asString(c["protocol"]),
        createdAt: Number(c["createdAt"] ?? 0),
        updatedAt: Number(c["updatedAt"] ?? 0),
      }))
    : [];
  const detectedClis = Array.isArray(root["detectedClis"])
    ? root["detectedClis"].filter(isJsonRecord).map((c) => ({
        id: asString(c["id"]),
        binary: asString(c["binary"]),
        displayName: asString(c["displayName"]),
        detected: Boolean(c["detected"]),
        status: asString(c["status"]),
        executablePath: asString(c["executablePath"]),
        version: asString(c["version"]),
      }))
    : [];
  const codingPlans = Array.isArray(root["codingPlans"])
    ? root["codingPlans"].filter(isJsonRecord).map((cp) => {
        const readiness = isJsonRecord(cp["readiness"]) ? cp["readiness"] : {};
        return {
          codingPlan: asString(cp["codingPlan"]),
          displayName: asString(cp["displayName"]),
          state: asString(readiness["state"], "not_found"),
          credentialId: asString(readiness["credentialId"]),
          checkedAt: typeof readiness["checkedAt"] === "number" ? readiness["checkedAt"] : null,
        };
      })
    : [];
  const botModels = Array.isArray(root["botModels"])
    ? root["botModels"].filter(isJsonRecord).map((bm) => ({
        botId: asString(bm["botId"]),
        brain: parseSlotTarget(bm["brain"]),
        routineCheap: parseSlotTarget(bm["routineCheap"]),
        updatedAt: Number(bm["updatedAt"] ?? 0),
      }))
    : [];
  const quotaWindows = Array.isArray(root["quotaWindows"])
    ? root["quotaWindows"].filter(isJsonRecord).map((q) => ({
        subscriptionKey: asString(q["subscriptionKey"]),
        environmentId: asString(q["environmentId"]),
        status: asString(q["status"], "ok"),
        resetsAt: typeof q["resetsAt"] === "number" ? q["resetsAt"] : null,
        queuedCount: Number(q["queuedCount"] ?? 0),
      }))
    : [];
  return {
    environmentId: asString(root["environmentId"]),
    credentials,
    detectedClis,
    codingPlans,
    botModels,
    quotaWindows,
  };
}
