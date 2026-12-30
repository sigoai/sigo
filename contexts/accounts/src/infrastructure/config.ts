import { z } from "zod";

import type { AppleConfig } from "./apple.ts";
import type { AccountServiceConfig } from "./auth.ts";

const origin = z
  .url()
  .transform((value) => new URL(value))
  .refine(
    (url) =>
      url.origin === url.href.replace(/\/$/, "") &&
      (url.protocol === "https:" || url.hostname === "127.0.0.1" || url.hostname === "localhost"),
  )
  .transform((url) => url.origin);
const optionalOrigin = z.preprocess(
  (value) => (value === "" ? undefined : value),
  origin.optional(),
);
const optional = z.string().optional();

const environmentSchema = z.object({
  BETTER_AUTH_SECRET: z.string().min(32),
  SIGO_SERVICE_ORIGIN: origin,
  // Configured hosted Web origin. Self-hosted services without Web omit it (or leave it empty) and fall back to Desktop-only sign-in.
  SIGO_WEB_ORIGIN: optionalOrigin,
  SIGO_LARK_ENABLED: optional,
  // Public Relay origin advertised in discovery (ADR-0040). A self-hosted combined Worker omits it and serves Relay itself.
  SIGO_RELAY_ORIGIN: origin.optional(),
  GITHUB_CLIENT_ID: optional,
  GITHUB_CLIENT_SECRET: optional,
  GOOGLE_CLIENT_ID: optional,
  GOOGLE_CLIENT_SECRET: optional,
  // Sign in with Apple: Services ID (Web), App bundle id (iOS native), Team ID, developer key id, and .p8 private key.
  APPLE_CLIENT_ID: optional,
  APPLE_APP_BUNDLE_IDENTIFIER: optional,
  APPLE_TEAM_ID: optional,
  APPLE_KEY_ID: optional,
  APPLE_PRIVATE_KEY: optional,
});

function provider(clientId: string | undefined, clientSecret: string | undefined) {
  return clientId && clientSecret ? { clientId, clientSecret } : undefined;
}

/** All five Apple fields are required together: Web and iOS share one account identity, so omit Apple entirely if either side cannot function. */
function apple(value: z.infer<typeof environmentSchema>): AppleConfig | undefined {
  const {
    APPLE_CLIENT_ID: servicesId,
    APPLE_APP_BUNDLE_IDENTIFIER: bundleId,
    APPLE_TEAM_ID: teamId,
    APPLE_KEY_ID: keyId,
    APPLE_PRIVATE_KEY: privateKey,
  } = value;
  if (!servicesId || !bundleId || !teamId || !keyId || !privateKey) return;
  return { servicesId, bundleId, teamId, keyId, privateKey };
}

/**
 * Reads account service config from Worker bindings. Returns undefined when the secret or origin is missing (fail closed for account routes);
 * missing credentials for an individual provider simply omit that sign-in method.
 */
export function readAccountServiceConfig(env: unknown): AccountServiceConfig | undefined {
  const parsed = environmentSchema.safeParse(env);
  if (!parsed.success) return;
  const value = parsed.data;
  const github = provider(value.GITHUB_CLIENT_ID, value.GITHUB_CLIENT_SECRET);
  const google = provider(value.GOOGLE_CLIENT_ID, value.GOOGLE_CLIENT_SECRET);
  const appleConfig = apple(value);
  return {
    secret: value.BETTER_AUTH_SECRET,
    serviceOrigin: value.SIGO_SERVICE_ORIGIN,
    ...(value.SIGO_LARK_ENABLED === "true" && { lark: true }),
    ...(value.SIGO_WEB_ORIGIN && { webOrigin: value.SIGO_WEB_ORIGIN }),
    relayOrigin: value.SIGO_RELAY_ORIGIN ?? value.SIGO_SERVICE_ORIGIN,
    providers: { ...(github && { github }), ...(google && { google }) },
    ...(appleConfig && { apple: appleConfig }),
  };
}
