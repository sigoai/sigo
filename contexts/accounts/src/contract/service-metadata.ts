import { readRelayOrigin } from "@sigo/relay/contract";
import { z } from "zod";

/** Path serving `/.well-known/sigo` metadata (mounted by the service worker). */
export const SERVICE_METADATA_PATH = "/.well-known/sigo";
/** Version 2 adds the required `relay` origin (ADR-0040); version 1 documents are not supported. */
export const SERVICE_METADATA_VERSION = 2;

/**
 * Loopback origin (RFC 8252 §7.3): `http://127.0.0.1` or `http://localhost` on any port. Local workbench pages are hosted
 * by Host daemon on a loopback port (ADR-0014) that may vary per run, so validate by host without pinning a port. Accepts only canonical origin strings.
 */
export function isLoopbackOrigin(origin: string): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  return (
    url.protocol === "http:" &&
    (url.hostname === "127.0.0.1" || url.hostname === "localhost") &&
    url.origin === origin
  );
}

/** Browser origins accepted by the service: the configured Web origin (SIGO_WEB_ORIGIN) or loopback origins (local workbench pages). */
export function isAllowedWebOrigin(
  webOrigin: string | undefined,
  origin: string | null | undefined,
): boolean {
  return (
    typeof origin === "string" &&
    ((webOrigin !== undefined && webOrigin !== "" && origin === webOrigin) ||
      isLoopbackOrigin(origin))
  );
}

export const accountProviderSchema: z.ZodEnum<{
  github: "github";
  google: "google";
  apple: "apple";
}> = z.enum(["github", "google", "apple"]);
export type AccountProvider = z.infer<typeof accountProviderSchema>;

/** `/.well-known/sigo`: clients use this to confirm a service URL is usable, list sign-in providers, and locate JWKS. */
export const serviceMetadataSchema: z.ZodObject<{
  service: z.ZodLiteral<"sigo">;
  version: z.ZodNumber;
  providers: z.ZodArray<typeof accountProviderSchema>;
  jwks: z.ZodURL;
  web: z.ZodOptional<z.ZodURL>;
  lark: z.ZodOptional<z.ZodBoolean>;
  relay: z.ZodURL;
}> = z.object({
  service: z.literal("sigo"),
  version: z.number().int().positive(),
  providers: z.array(accountProviderSchema),
  jwks: z.url(),
  /** Web origin allowed to sign in to the service (SIGO_WEB_ORIGIN): omitted when self-hosted without Web. */
  web: z.url().optional(),
  lark: z.boolean().optional(),
  /**
   * Relay origin for Environment WebSockets and the Live Preview proxy (ADR-0040). The official Service uses a separate
   * origin; a self-hosted Service sets it to its own origin. Clients build every transport URL from this value, so it
   * must be a bare origin accepted by `readRelayOrigin` (https, or http://127.0.0.1 for local development).
   */
  relay: z.url().refine((value) => readRelayOrigin(value)?.origin === value),
});
export type ServiceMetadata = z.infer<typeof serviceMetadataSchema>;

/** Evaluation result for `/.well-known/sigo` when switching services; clients translate failure reasons into UI copy. */
export type ServiceCheck =
  | { ok: true; metadata: ServiceMetadata }
  /** Not a Sigo service (404, webpage, or unrelated JSON). */
  | { ok: false; reason: "not_sigo" }
  /** Service is newer than the client and metadata version is unrecognized. */
  | { ok: false; reason: "unsupported_version" }
  /** Service-declared origin (SIGO_SERVICE_ORIGIN) differs from the entered URL: token verification and sign-in callbacks would fail. */
  | { ok: false; reason: "origin_mismatch"; declared: string }
  /** Service only allows sign-in from a different Web origin (SIGO_WEB_ORIGIN), or has no Web origin configured. */
  | { ok: false; reason: "web_not_allowed"; web?: string | undefined }
  /** Service has no sign-in providers configured (missing OAuth credentials). */
  | { ok: false; reason: "no_providers" };

/**
 * Checks whether `service` metadata allows switching to it. `webOrigin` is the current page's origin; mobile and desktop do not use CORS and omit it.
 * Metadata is external input, so this also validates it against the schema.
 */
export function checkServiceMetadata(
  service: URL,
  body: unknown,
  webOrigin?: string,
): ServiceCheck {
  const version = z.object({ service: z.literal("sigo"), version: z.number() }).safeParse(body);
  if (!version.success) return { ok: false, reason: "not_sigo" };
  if (version.data.version !== SERVICE_METADATA_VERSION)
    return { ok: false, reason: "unsupported_version" };
  const parsed = serviceMetadataSchema.safeParse(body);
  if (!parsed.success) return { ok: false, reason: "not_sigo" };
  const metadata = parsed.data;
  const declared = new URL(metadata.jwks).origin;
  if (declared !== service.origin) return { ok: false, reason: "origin_mismatch", declared };
  // Local workbench pages run on a loopback origin: the service always accepts loopback origins regardless of its registered Web origin.
  const allowedWeb = metadata.web ? new URL(metadata.web).origin : undefined;
  if (webOrigin !== undefined && !isAllowedWebOrigin(allowedWeb, webOrigin))
    return {
      ok: false,
      reason: "web_not_allowed",
      ...(allowedWeb !== undefined && { web: allowedWeb }),
    };
  // Lark callbacks require the configured Web origin, including for loopback pages.
  const webLark =
    metadata.lark && allowedWeb && (webOrigin === undefined || webOrigin === allowedWeb);
  if (metadata.providers.length === 0 && !webLark) return { ok: false, reason: "no_providers" };
  return { ok: true, metadata };
}
