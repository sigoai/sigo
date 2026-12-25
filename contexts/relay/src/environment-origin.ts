import { z } from "zod";

// ---- EnvironmentLink origin (ADR-0100): what an Environment is on its computer. Its state directory decides it, never the caller. ----

export const MAX_ORIGIN_LABEL = 64;

/** Unpadded base64url of an HMAC-SHA-256: recognizes a computer and OS user within one Account. Not a credential. */
const hostKeySchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

/** Rejected, not normalized, when malformed: the Environment signs exactly these characters. */
const labelSchema = z
  .string()
  .min(1)
  .max(MAX_ORIGIN_LABEL)
  // oxlint-disable-next-line no-control-regex -- a control character would make the signed message ambiguous
  .regex(/^[^\u0000-\u001f\u007f-\u009f\p{Cs}]+$/u)
  .refine((label) => label === label.trim());

type InstalledOrigin = z.ZodObject<
  { kind: z.ZodLiteral<"installed">; hostKey: z.ZodString },
  z.core.$strict
>;
type DevelopmentOrigin = z.ZodObject<
  { kind: z.ZodLiteral<"development">; hostKey: z.ZodString; label: z.ZodString },
  z.core.$strict
>;
type CloudOrigin = z.ZodObject<{ kind: z.ZodLiteral<"cloud"> }, z.core.$strict>;

const installedOriginSchema: InstalledOrigin = z.strictObject({
  kind: z.literal("installed"),
  hostKey: hostKeySchema,
});
const developmentOriginSchema: DevelopmentOrigin = z.strictObject({
  kind: z.literal("development"),
  hostKey: hostKeySchema,
  label: labelSchema,
});

/** What an Environment may state about itself. Only the Service assigns `cloud`. */
export const reportedEnvironmentOriginSchema: z.ZodDiscriminatedUnion<
  [InstalledOrigin, DevelopmentOrigin],
  "kind"
> = z.discriminatedUnion("kind", [installedOriginSchema, developmentOriginSchema]);
export type ReportedEnvironmentOrigin = z.infer<typeof reportedEnvironmentOriginSchema>;

/** The origin of a persisted EnvironmentLink. */
export const environmentOriginSchema: z.ZodDiscriminatedUnion<
  [InstalledOrigin, DevelopmentOrigin, CloudOrigin],
  "kind"
> = z.discriminatedUnion("kind", [
  installedOriginSchema,
  developmentOriginSchema,
  z.strictObject({ kind: z.literal("cloud") }),
]);
export type EnvironmentOrigin = z.infer<typeof environmentOriginSchema>;

interface WithOrigin {
  /** Missing while the Environment has not reported one; it then counts as an ordinary computer. */
  readonly origin?: EnvironmentOrigin | undefined;
}

export function isDevelopmentEnvironment({ origin }: WithOrigin): boolean {
  return origin?.kind === "development";
}

/**
 * The computers that a client offers anywhere outside Settings > Devices: Inbox, filters, Spaces, and pickers. A release
 * build leaves out development Environments, which still count toward the quota.
 */
export function workbenchComputers<T extends WithOrigin>(
  computers: readonly T[],
  developmentBuild: boolean,
): T[] {
  return computers.filter((computer) => developmentBuild || !isDevelopmentEnvironment(computer));
}

/**
 * Body of the environment-signed `PUT accountEnvironmentOriginPath(id)`. `accountId` is the Account that the host key
 * was derived for, so a delayed report cannot reach a later link to another Account.
 */
export const environmentOriginReportSchema: z.ZodObject<
  { accountId: z.ZodString; origin: typeof reportedEnvironmentOriginSchema },
  z.core.$strict
> = z.strictObject({
  accountId: z.string().min(1).max(128),
  origin: reportedEnvironmentOriginSchema,
});
export type EnvironmentOriginReport = z.infer<typeof environmentOriginReportSchema>;

/**
 * Proof of key possession payload when registering an EnvironmentLink: signed by the environment private key (ECDSA P-256, SHA-256, P1363).
 * Binds service, account, environment, and origin, so the proof cannot be replayed for another account or environment
 * or with another origin. The kind fixes the number of fields and no field contains NUL, so the message is unambiguous.
 */
export function environmentLinkMessage(
  serviceOrigin: string,
  accountId: string,
  environmentId: string,
  origin: ReportedEnvironmentOrigin,
): string {
  const fields = [serviceOrigin, accountId, environmentId, origin.kind, origin.hostKey];
  if (origin.kind === "development") fields.push(origin.label);
  return `Sigo environment link v2\0${fields.join("\0")}`;
}
