import {
  codingPlanTarget,
  findCuratedModel,
  getCredentialDisplayName,
  getModelProvider,
  getProviderEndpoint,
  type CliSubscriptionKind,
  type CodingPlanReadiness,
  type CredentialBalanceResult,
  type ListedModelProviderId,
  type ModelCredentialStatus,
  type ModelCredentialSummary,
  type ModelSlotConfig,
  type ModelSlotTarget,
} from "../contract.ts";
import type { AddProviderMarkId } from "./add-provider-copy.ts";
import { PROVIDER_CONSOLE_NAME, hostOf } from "./add-provider-copy.ts";
import type { ReadinessTone } from "./readiness-copy.ts";
import { readinessTone } from "./readiness-copy.ts";

const SHORT_DATE_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

function formatShortUtcDate(timestamp: number | null): string | null {
  if (timestamp === null || !Number.isFinite(timestamp) || timestamp <= 0) return null;
  const date = new Date(timestamp);
  const month = SHORT_DATE_MONTHS[date.getUTCMonth()];
  if (!month) return null;
  return `${month} ${date.getUTCDate()}`;
}

export interface BotModelCredentialStatusDisplay {
  readonly kind: Exclude<ModelCredentialStatus, "unverified">;
  readonly tone: ReadinessTone;
  readonly text: string;
}

/** Shared credential row status display for Web and Mobile Bot model settings sections. */
export function describeBotModelCredentialStatus(
  credential: ModelCredentialSummary,
): BotModelCredentialStatusDisplay {
  const last4 = credential.keyLast4.trim();
  const masked = last4 ? `••••${last4}` : "";

  if (credential.status === "out_of_credit") {
    return {
      kind: "out_of_credit",
      tone: "attention",
      text: masked ? `Out of credit · ${masked}` : "Out of credit",
    };
  }
  if (credential.status === "invalid_key") {
    return {
      kind: "invalid_key",
      tone: "danger",
      text: masked ? `Key rejected · ${masked}` : "Key rejected",
    };
  }
  const verifiedDate = formatShortUtcDate(credential.checkedAt);
  const parts: string[] = [];
  if (masked) parts.push(`API key ${masked}`);
  if (verifiedDate) parts.push(`verified ${verifiedDate}`);
  return {
    kind: "ok",
    tone: "done",
    text: parts.length > 0 ? parts.join(" · ") : "Ready",
  };
}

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
    : (credential.baseUrl ?? hostOf(credential.baseUrl, getCredentialDisplayName(credential)));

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

  const keyDisplay = credential.keyLast4
    ? `••••${credential.keyLast4}`
    : isListed
      ? "No key"
      : "Optional / None";
  const usedByDisplay = usedByBotNames.length > 0 ? usedByBotNames.join(", ") : "No Bots";

  const rows: ManageCredentialFactRow[] = [
    { label: "Status", value: statusValue, dotTone: statusTone },
    { label: "API key", value: keyDisplay, mono: true },
    { label: "Saved on", value: `${computerName} · encrypted` },
    { label: "Sent only to", value: endpointHost },
  ];

  if (!isListed) {
    rows.push({
      label: "Protocol",
      value: credential.protocol === "anthropic-messages" ? "Anthropic API" : "OpenAI API",
    });
  }

  rows.push({ label: "Used by", value: usedByDisplay });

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
