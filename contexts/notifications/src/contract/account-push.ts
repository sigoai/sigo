import { z } from "zod";

import { liveActivityKeySchema, pushRegistrationWithLiveActivitySchema } from "./live-activity.ts";
import { pushRegistrationSchema } from "./push-content.ts";
import { pushGatewayRegistrationSchema, sealedPushMessageSchema } from "./push-gateway.ts";

/** Account-level mobile push token registration route (ADR-0052): lets mobile-only accounts without linked computers receive Workspace pushes. */
export const ACCOUNT_PUSH_DEVICES_PREFIX = "/v1/push/account-devices/";

export function accountPushDevicePath(device: string): string {
  return ACCOUNT_PUSH_DEVICES_PREFIX + encodeURIComponent(device);
}

export function readAccountPushDevicePath(pathname: string): string | undefined {
  if (!pathname.startsWith(ACCOUNT_PUSH_DEVICES_PREFIX)) return;
  const device = pathname.slice(ACCOUNT_PUSH_DEVICES_PREFIX.length);
  return z.uuid().safeParse(device).success ? device : undefined;
}

// ---- Self-hosted services via the official gateway (ADR-0007, SIGO-83) ----
// The official app registers an installation with the official gateway (installation ID + installation secret known only to the phone)
// and issues one push credential per computer (per push registration). The credential is sent to the computer end-to-end encrypted inside the push registration;
// a self-hosted service's Host daemon uses it to submit sealed deliveries and Live Activity reports to the official gateway.
// The gateway authenticates only by credential (ignoring the origin server) and rate-limits per credential; credentials are revoked when the computer revokes the device or the app signs out.
// The gateway stores only SHA-256 hashes of installation secrets and credentials, never plaintext.

/** 32-byte random secret encoded as base64url: used for both installation secrets and push credentials. */
const gatewaySecret = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export const pushInstallationSecretSchema: z.ZodString = gatewaySecret;
export const pushCredentialSchema: z.ZodString = gatewaySecret;

export const PUSH_INSTALLATIONS_PREFIX = "/v1/push/installations/";
export const PUSH_CREDENTIAL_PATH = "/v1/push/credential";

/** Routes called by the phone (with installation secret): `DELETE` the whole installation, `POST credentials` to issue a credential, `PUT live-activity` to register Live Activity tokens. */
export interface PushInstallationRoute {
  installation: string;
  action: "installation" | "credentials" | "live-activity";
}

export function pushInstallationPath(
  installation: string,
  ...rest: [] | ["credentials"] | ["live-activity"]
): string {
  return PUSH_INSTALLATIONS_PREFIX + [installation, ...rest].map(encodeURIComponent).join("/");
}

export function readPushInstallationPath(pathname: string): PushInstallationRoute | undefined {
  if (!pathname.startsWith(PUSH_INSTALLATIONS_PREFIX)) return;
  const [installation, action, extra] = pathname.slice(PUSH_INSTALLATIONS_PREFIX.length).split("/");
  if (!installation || !z.uuid().safeParse(installation).success || extra !== undefined) return;
  if (action === undefined) return { installation, action: "installation" };
  if (action === "credentials" || action === "live-activity") return { installation, action };
}

/** Routes called by Host daemon (with push credential): `DELETE` the credential itself, `POST send` / `receipts`, `PUT` / `DELETE live-activity`. */
export type PushCredentialAction = "credential" | "send" | "receipts" | "live-activity";

export function pushCredentialPath(
  ...rest: [] | ["send"] | ["receipts"] | ["live-activity"]
): string {
  return [PUSH_CREDENTIAL_PATH, ...rest].join("/");
}

export function readPushCredentialPath(pathname: string): PushCredentialAction | undefined {
  if (pathname === PUSH_CREDENTIAL_PATH) return "credential";
  if (!pathname.startsWith(`${PUSH_CREDENTIAL_PATH}/`)) return;
  const action = pathname.slice(PUSH_CREDENTIAL_PATH.length + 1);
  if (action === "send" || action === "receipts" || action === "live-activity") return action;
}

/**
 * Phone `POST installations/<installation>/credentials`: issue a credential for one push registration (one computer).
 * Re-issuing for the same registration rotates the credential (invalidating the previous one) and updates the token.
 * The first issuance creates the installation and locks in its installation secret.
 */
export const pushCredentialRequestSchema: z.ZodObject<{
  registration: z.ZodUUID;
  token: z.ZodString;
  platform: z.ZodEnum<{ ios: "ios"; android: "android" }>;
}> = pushRegistrationSchema.pick({ registration: true, token: true, platform: true }).strict();
export type PushCredentialRequest = z.infer<typeof pushCredentialRequestSchema>;

export const pushCredentialIssuedSchema: z.ZodObject<{ credential: z.ZodString }> = z.object({
  credential: pushCredentialSchema,
});

/** Credential attached to a push registration: which official gateway issued it and the credential itself. Only sent by the official app signed into a self-hosted service. */
export const gatewayCredentialSchema: z.ZodObject<{
  gateway: z.ZodString;
  credential: z.ZodString;
}> = z
  .object({
    gateway: z
      .string()
      .max(256)
      .refine((value) => {
        try {
          const url = new URL(value);
          return (
            url.origin === value &&
            (url.protocol === "https:" ||
              (url.protocol === "http:" && url.hostname === "127.0.0.1"))
          );
        } catch {
          return false;
        }
      }),
    credential: pushCredentialSchema,
  })
  .strict();
export type GatewayCredential = z.infer<typeof gatewayCredentialSchema>;

// The Service must never send credentials or ciphertext to a caller-selected URL.
export const accountGatewayCredentialSchema: z.ZodObject<{
  gateway: z.ZodString;
  credential: z.ZodString;
}> = gatewayCredentialSchema.extend({
  gateway: z
    .string()
    .refine(
      (origin) => origin === "https://api.sigo.sh" || origin === "https://api.staging.sigo.sh",
    ),
});

/** A keyed Account registration can carry a credential when the phone uses a self-hosted Service. */
export const accountPushRegistrationSchema: z.ZodObject<{
  token: z.ZodString;
  platform: z.ZodEnum<{ ios: "ios"; android: "android" }>;
  development: z.ZodDefault<z.ZodBoolean>;
  encryptionKey: z.ZodOptional<z.ZodString>;
  gatewayCredential: z.ZodOptional<typeof accountGatewayCredentialSchema>;
}> = pushGatewayRegistrationSchema
  .extend({
    development: z.boolean().default(false),
    encryptionKey: pushRegistrationSchema.shape.encryptionKey.optional(),
    gatewayCredential: accountGatewayCredentialSchema.optional(),
  })
  .refine((value) => !value.gatewayCredential || value.encryptionKey !== undefined);
export type AccountPushRegistration = z.input<typeof accountPushRegistrationSchema>;

/** Push registration extended with Live Activity registration and an official gateway credential; older Host daemons ignore both fields. */
export const pushRegistrationForGatewaySchema: z.ZodObject<{
  registration: z.ZodUUID;
  encryptionKey: z.ZodString;
  token: z.ZodString;
  platform: z.ZodEnum<{ ios: "ios"; android: "android" }>;
  doneOnlyWhenAway: z.ZodDefault<z.ZodBoolean>;
  liveActivity: z.ZodOptional<typeof liveActivityKeySchema>;
  gatewayCredential: z.ZodOptional<typeof gatewayCredentialSchema>;
}> = pushRegistrationWithLiveActivitySchema.extend({
  gatewayCredential: gatewayCredentialSchema.optional(),
});
export type PushRegistrationForGateway = z.infer<typeof pushRegistrationForGatewaySchema>;
/** Registration input shape: `doneOnlyWhenAway` may be omitted (older app versions). */
export type PushRegistrationForGatewayInput = z.input<typeof pushRegistrationForGatewaySchema>;

/** Credential `POST send`: device is determined by the credential, so the request carries only the forward ID and sealed message. */
export const pushCredentialSendSchema: z.ZodObject<{
  id: z.ZodUUID;
  message: typeof sealedPushMessageSchema;
}> = z.object({ id: z.uuid(), message: sealedPushMessageSchema }).strict();
