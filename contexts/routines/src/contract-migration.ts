import { z } from "zod";

import {
  botIdPattern,
  routineIdPattern,
  routineModelSlotSchema,
  routineTriggerSchema,
  sha256HexPattern,
  uuidPattern,
  type RoutineModelSlot,
  type RoutineTrigger,
  type RoutineTriggerInput,
} from "./contract-triggers.ts";

// ---- Migration Bundle Contracts (Stage 6 SIGO-379 `BotMigrationBundle`) ----

export interface WebhookRouteMigrationRecord {
  readonly routeId: string;
  readonly tokenHash: string;
  readonly urlOrigin: string;
  readonly hmacHeader?: string | undefined;
  readonly hmacAlgorithm: "sha256";
  readonly hmacSecret?: string | undefined;
}
export const webhookRouteMigrationRecordSchema: z.ZodType<WebhookRouteMigrationRecord> = z.object({
  routeId: z.string().regex(uuidPattern),
  tokenHash: z.string().regex(sha256HexPattern),
  urlOrigin: z.string().url().max(256),
  hmacHeader: z.string().trim().min(1).max(120).optional(),
  hmacAlgorithm: z.literal("sha256"),
  hmacSecret: z.string().min(1).max(512).optional(),
});

export interface RoutineMigrationEntry {
  readonly id: string;
  readonly name: string;
  readonly instructions: string;
  readonly trigger: RoutineTrigger;
  readonly modelSlot: RoutineModelSlot;
  readonly enabled: boolean;
  readonly cooldownMs: number;
  readonly webhookRoute?: WebhookRouteMigrationRecord | undefined;
}
export const routineMigrationEntrySchema: z.ZodType<RoutineMigrationEntry> = z.object({
  id: z.string().regex(routineIdPattern),
  name: z.string().trim().min(1).max(120),
  instructions: z.string().trim().min(1).max(4000),
  trigger: routineTriggerSchema,
  modelSlot: routineModelSlotSchema,
  enabled: z.boolean(),
  cooldownMs: z.number().int().nonnegative(),
  webhookRoute: webhookRouteMigrationRecordSchema.optional(),
});

export interface BotRoutinesMigrationBundle {
  readonly version: 1;
  readonly botId: string;
  readonly notificationsMuted: boolean;
  readonly routines: readonly RoutineMigrationEntry[];
}
export const botRoutinesMigrationBundleSchema: z.ZodType<BotRoutinesMigrationBundle> = z.object({
  version: z.literal(1),
  botId: z.string().regex(botIdPattern),
  notificationsMuted: z.boolean(),
  routines: z.array(routineMigrationEntrySchema),
});

export interface RepointWebhookTarget {
  readonly routeId: string;
  readonly routineId: string;
  readonly botId: string;
  readonly targetEnvironmentId: string;
  readonly targetIngressPublicKey: string;
}

// ---- Pure Contract Helpers ----

/** Build the public `hooks.<service>` origin for Webhook Routines from a Relay service URL. */
export function buildWebhookHooksOrigin(serviceOrigin?: string): string {
  if (!serviceOrigin) return "https://hooks.sigo.sh";
  try {
    const url = new URL(serviceOrigin);
    if (url.hostname === "127.0.0.1" || url.hostname === "localhost") {
      return url.origin;
    }
    if (url.hostname.startsWith("hooks.")) {
      return url.origin;
    }
    const baseHost = url.host.replace(/^(?:relay|api)\./, "");
    return `${url.protocol}//hooks.${baseHost}`;
  } catch {
    return "https://hooks.sigo.sh";
  }
}

/** Construct the one-time full Webhook URL (`hooks.<service>/wh/<token>`). */
export function buildWebhookIngressUrl(origin: string, rawToken: string): string {
  const base = origin.endsWith("/") ? origin.slice(0, -1) : origin;
  return `${base}/wh/${rawToken}`;
}

/** Construct the permanent masked Webhook URL displayed everywhere after initial creation. */
export function buildMaskedWebhookUrl(origin: string): string {
  const base = origin.endsWith("/") ? origin.slice(0, -1) : origin;
  return `${base}/wh/••••••••`;
}

const WEBHOOK_URL_PATTERN = /\bhttps?:\/\/[^\s"'<>]+\/wh\/[A-Za-z0-9_-]{12,}/gi;
const WEBHOOK_PATH_PATTERN = /(^|[\s"'`(])\/wh\/[A-Za-z0-9_-]{12,}/g;
const RAW_WEBHOOK_TOKEN_PATTERN = /\bwh_[A-Za-z0-9_-]{16,}\b/g;

/**
 * Scrub accidentally pasted Webhook URLs or raw `wh_*` tokens from chat text
 * so secrets are never echoed in `BotConversation` or forwarded to an LLM.
 */
export function scrubWebhookTokens(text: string): {
  readonly scrubbedText: string;
  readonly redactedCount: number;
} {
  let redactedCount = 0;
  let result = text.replace(WEBHOOK_URL_PATTERN, () => {
    redactedCount += 1;
    return "[redacted webhook URL]";
  });
  result = result.replace(WEBHOOK_PATH_PATTERN, (_match, prefix: string) => {
    redactedCount += 1;
    return `${prefix}[redacted webhook path]`;
  });
  result = result.replace(RAW_WEBHOOK_TOKEN_PATTERN, () => {
    redactedCount += 1;
    return "[redacted webhook token]";
  });
  return { scrubbedText: result, redactedCount };
}

/** Format a concise human-readable description of a Routine's Trigger. */
export function formatTriggerSummary(trigger: RoutineTrigger | RoutineTriggerInput): string {
  if (trigger.kind === "schedule") {
    if (trigger.scheduleKind === "cron" && trigger.cron) {
      return `Cron ${trigger.cron}${trigger.timezone && trigger.timezone !== "UTC" ? ` (${trigger.timezone})` : " (UTC)"}`;
    }
    const ms = trigger.intervalMs ?? 3_600_000;
    if (ms >= 86_400_000 && ms % 86_400_000 === 0) {
      const days = ms / 86_400_000;
      return days === 1 ? "Every day" : `Every ${days} days`;
    }
    if (ms >= 3_600_000 && ms % 3_600_000 === 0) {
      const hours = ms / 3_600_000;
      return hours === 1 ? "Every hour" : `Every ${hours} hours`;
    }
    if (ms >= 60_000 && ms % 60_000 === 0) {
      const minutes = ms / 60_000;
      return minutes === 1 ? "Every minute" : `Every ${minutes} min`;
    }
    return `Every ${Math.max(1, Math.round(ms / 1000))}s`;
  }
  if (trigger.kind === "condition") {
    const opLabel =
      trigger.operator === "gt"
        ? ">"
        : trigger.operator === "gte"
          ? ">="
          : trigger.operator === "lt"
            ? "<"
            : trigger.operator === "lte"
              ? "<="
              : trigger.operator === "increased"
                ? "+="
                : "changed";
    const sourceLabel =
      trigger.source.sourceKind === "repository"
        ? `repo ${trigger.source.metric}`
        : `${trigger.source.toolName} (${trigger.source.metric})`;
    if (trigger.operator === "changed") {
      return `${sourceLabel} changes`;
    }
    return `${sourceLabel} ${opLabel} ${trigger.threshold ?? 0}`;
  }
  const hmacNote =
    "hasHmacSecret" in trigger
      ? trigger.hasHmacSecret
        ? " · HMAC verified"
        : ""
      : trigger.hmacSecret
        ? " · HMAC verified"
        : "";
  const urlPreview = "maskedUrl" in trigger ? trigger.maskedUrl : "Sealed inbound URL";
  return `${urlPreview}${hmacNote}`;
}

/** Format a push Cooldown duration into a compact label. */
export function formatCooldownLabel(cooldownMs: number): string {
  if (cooldownMs <= 0) return "Off";
  if (cooldownMs >= 3_600_000 && cooldownMs % 3_600_000 === 0) {
    return `${cooldownMs / 3_600_000}h cooldown`;
  }
  if (cooldownMs >= 60_000) {
    return `${Math.round(cooldownMs / 60_000)}m cooldown`;
  }
  return `${Math.max(1, Math.round(cooldownMs / 1000))}s cooldown`;
}
