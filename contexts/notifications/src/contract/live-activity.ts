import { z } from "zod";

import { pushRegistrationSchema } from "./push-content.ts";

// ---- Lock-screen Live Activity (ADR-0007): one per account, aggregating all computers. ----
// Plaintext contains only computer count and three counts; the leading Needs you item (title, question) is sealed by the environment using the phone's display key.
// Widget Extension reads the same key from the App Group file to decrypt; if decryption fails, only counts are shown.

/** ActivityKit attribute type name: `attributes-type` for push-to-start, matching the Swift struct name. */
export const LIVE_ACTIVITY_ATTRIBUTES_TYPE = "SigoActivityAttributes";

/** A phone's Live Activity registration: account-level installation ID and a dedicated display key (never reusing the push key). */
export const liveActivityKeySchema: z.ZodObject<{
  installation: z.ZodUUID;
  displayKey: z.ZodString;
}> = z.object({
  installation: z.uuid(),
  displayKey: z.string().regex(/^[A-Za-z0-9+/]{43}=$/),
});
export type LiveActivityKey = z.infer<typeof liveActivityKeySchema>;

/** Live Activity registration attached to a push registration (sent only by Live-Activity-capable iOS devices); older Host daemons ignore this field. */
export const pushRegistrationWithLiveActivitySchema: z.ZodObject<{
  registration: z.ZodUUID;
  encryptionKey: z.ZodString;
  token: z.ZodString;
  platform: z.ZodEnum<{ ios: "ios"; android: "android" }>;
  doneOnlyWhenAway: z.ZodDefault<z.ZodBoolean>;
  liveActivity: z.ZodOptional<typeof liveActivityKeySchema>;
}> = pushRegistrationSchema.extend({ liveActivity: liveActivityKeySchema.optional() });
export type PushRegistrationWithLiveActivity = z.infer<
  typeof pushRegistrationWithLiveActivitySchema
>;

export function liveActivityAssociatedData(installation: string): string {
  return `Sigo live activity v1\n${installation}`;
}

/** Counts of the Local Tasks of all Bots, sealed inside Live Activity for IOSLockScreen `scene=bots` (Decision 0053). */
export interface LiveActivityBotSummary {
  running: number;
  waiting: number;
}

/** Leading Needs you item sealed inside Live Activity. Matches Swift-side decoding. */
export interface LiveActivityFront {
  title: string;
  message: string | null;
  bots?: LiveActivityBotSummary | undefined;
}

export const liveActivityFrontSchema: z.ZodType<LiveActivityFront> = z.object({
  title: z.string(),
  message: z.string().nullable(),
  bots: z
    .object({
      running: z.number().int().min(0).max(9999),
      waiting: z.number().int().min(0).max(9999),
    })
    .optional(),
});

/** Formats the canonical Bots Live Activity copy (`IOSLockScreen` `scene=bots`, Decision 0053). */
export function formatBotLiveActivityText(running: number, waiting: number): string {
  const tasksLabel = running === 1 ? "task" : "tasks";
  const needLabel = waiting === 1 ? "needs" : "need";
  return `Bots · ${running} ${tasksLabel} running · ${waiting} ${needLabel} you`;
}

/** Per-installation cap on the sealed leading item (base64): keeps total Live Activity push size within 4 KB. */
export const MAX_SEALED_FRONT_LENGTH = 1024;
/** Maximum number of installation ciphertexts included in one computer's report: one account will not have more phones, and this caps request body size. */
export const MAX_LIVE_ACTIVITY_INSTALLATIONS = 6;

const count = z.number().int().min(0).max(9999);

export const liveActivityCountsSchema: z.ZodObject<{
  waiting: z.ZodNumber;
  working: z.ZodNumber;
  doneToday: z.ZodNumber;
}> = z.object({ waiting: count, working: count, doneToday: count }).strict();
export type LiveActivityCounts = z.infer<typeof liveActivityCountsSchema>;

/**
 * Environment `PUT live-activity`: this computer's current counts and ciphertexts for the leading Needs you item (one per installation).
 * `since` is when that item entered Needs you; the gateway uses it only to pick the leading item across computers and never sends it to APNs.
 */
export const liveActivityReportSchema: z.ZodObject<{
  counts: typeof liveActivityCountsSchema;
  front: z.ZodNullable<
    z.ZodObject<{
      since: z.ZodNumber;
      sealed: z.ZodRecord<z.ZodUUID, z.ZodBase64>;
    }>
  >;
}> = z
  .object({
    counts: liveActivityCountsSchema,
    front: z
      .object({
        since: z.number().int().nonnegative(),
        sealed: z
          .record(z.uuid(), z.base64().min(40).max(MAX_SEALED_FRONT_LENGTH))
          .refine((sealed) => Object.keys(sealed).length <= MAX_LIVE_ACTIVITY_INSTALLATIONS),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type LiveActivityReport = z.infer<typeof liveActivityReportSchema>;

/**
 * Live Activity `content-state`: matches `SigoActivityAttributes.ContentState` fields in Swift.
 * `front` is the leading item sealed for this installation, or null if nothing needs you or no key is registered for this installation.
 */
export interface LiveActivityState {
  computers: number;
  waiting: number;
  working: number;
  doneToday: number;
  front: string | null;
}

/** APNs environment that issued the Live Activity token: must match the build's `aps-environment` or sending to the wrong host yields BadDeviceToken. */
export const APNS_ENVIRONMENTS = ["sandbox", "production"] as const;
export type ApnsEnvironment = (typeof APNS_ENVIRONMENTS)[number];

const apnsToken = z.string().regex(/^[0-9a-fA-F]{32,512}$/);

/**
 * Phone (account session) `PUT /v1/live-activity/installations/<installation>`: register or update the push-to-start token
 * and the active Live Activity update token. `activity: null` indicates the Live Activity ended (dismissed by user or ended by system).
 */
export const liveActivityInstallationSchema: z.ZodObject<{
  apnsEnvironment: z.ZodEnum<{ sandbox: "sandbox"; production: "production" }>;
  startToken: z.ZodOptional<z.ZodString>;
  activity: z.ZodOptional<z.ZodNullable<z.ZodObject<{ token: z.ZodString }>>>;
  development: z.ZodOptional<z.ZodBoolean>;
}> = z
  .object({
    apnsEnvironment: z.enum(APNS_ENVIRONMENTS),
    startToken: apnsToken.optional(),
    activity: z.object({ token: apnsToken }).strict().nullable().optional(),
    /** A development build of the app: its Live Activity also counts development Environments (ADR-0100). */
    development: z.boolean().optional(),
  })
  .strict();
export type LiveActivityInstallation = z.infer<typeof liveActivityInstallationSchema>;

/**
 * Installation registration response. `active: false` means the gateway considers the Live Activity ended or counts zeroed, so the app may end it locally.
 * Older services omit `active`, in which case the app treats state as unknown and leaves local Live Activities untouched.
 */
export const liveActivityRegisteredSchema: z.ZodObject<{
  registered: z.ZodLiteral<true>;
  active: z.ZodOptional<z.ZodBoolean>;
}> = z.object({ registered: z.literal(true), active: z.boolean().optional() });
export type LiveActivityRegistered = z.infer<typeof liveActivityRegisteredSchema>;

export const LIVE_ACTIVITY_INSTALLATIONS_PREFIX = "/v1/live-activity/installations/";

export function liveActivityInstallationPath(installation: string): string {
  return LIVE_ACTIVITY_INSTALLATIONS_PREFIX + encodeURIComponent(installation);
}

export function readLiveActivityInstallationPath(pathname: string): string | undefined {
  if (!pathname.startsWith(LIVE_ACTIVITY_INSTALLATIONS_PREFIX)) return;
  const installation = pathname.slice(LIVE_ACTIVITY_INSTALLATIONS_PREFIX.length);
  return z.uuid().safeParse(installation).success ? installation : undefined;
}
