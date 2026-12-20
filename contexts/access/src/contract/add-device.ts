import { accountProviderSchema, MOBILE_SCHEME } from "@sigo/accounts/contract";
import { isRelayId, readRelayOrigin } from "@sigo/relay/contract";
import { z } from "zod";

import { deviceKindSchema, deviceLabelSchema, token } from "./device.ts";

// Add-device code: one-time credential issued locally by the Environment and redeemed by scanning ("Add phone" QR code).

/** QR code is valid for 5 minutes. */
export const ADD_DEVICE_CODE_LIFETIME_MS: number = 5 * 60 * 1000;

/** Redeem a one-time Add-device code over the Secure channel. The Host applies its current policy. */
export const addDeviceCodeRedemptionSchema: z.ZodObject<
  { code: z.ZodString; device: z.ZodOptional<typeof deviceLabelSchema> },
  z.core.$strict
> = z.strictObject({ code: token, device: deviceLabelSchema.optional() });
export type AddDeviceCodeRedemption = z.infer<typeof addDeviceCodeRedemptionSchema>;
export type AddDeviceCodeRejection = "invalid_ticket" | "device_revoked" | "update_client";

/** Authoritative Host enrollment outcomes for the owner who issued the code. */
export type AddDeviceCodeStatus =
  | { state: "waiting"; expiresAt: number }
  | {
      state: "redeemed";
      device: { name: string | null; kind: z.infer<typeof deviceKindSchema> | null };
    }
  | {
      state: "pending";
      approval: {
        deviceId: string;
        name: string | null;
        kind: z.infer<typeof deviceKindSchema> | null;
        code: string;
        expiresAt: number;
      };
    }
  | { state: "expired" | "denied" | "cancelled" | "revoked" };

export const addDeviceCodeStatusSchema: z.ZodType<AddDeviceCodeStatus> = z.discriminatedUnion(
  "state",
  [
    z.object({ state: z.literal("waiting"), expiresAt: z.number().int() }),
    z.object({
      state: z.literal("redeemed"),
      device: z.object({ name: z.string().nullable(), kind: deviceKindSchema.nullable() }),
    }),
    z.object({
      state: z.literal("pending"),
      approval: z.object({
        deviceId: z.string(),
        name: z.string().nullable(),
        kind: deviceKindSchema.nullable(),
        code: z.string(),
        expiresAt: z.number().int(),
      }),
    }),
    z.object({ state: z.enum(["expired", "denied", "cancelled", "revoked"]) }),
  ],
);

/**
 * Contents of the AddDevice QR code: Service, Environment, Environment public key fingerprint
 * (`environmentKeyFingerprint`), one-time Add-device code, one-time Account login handoff credential, and
 * display fields (Account name, sign-in provider, Computer name, and Computer count) shown on the
 * scanner's confirmation page. Display fields only help the user recognize "is this my computer" and
 * play no part in trust decisions.
 */
export const addDeviceCodeSchema: z.ZodObject<{
  service: z.ZodString;
  environmentId: z.ZodString;
  fingerprint: z.ZodString;
  code: z.ZodString;
  login: z.ZodString;
  account: z.ZodString;
  provider: z.ZodOptional<z.ZodEnum<{ github: "github"; google: "google"; apple: "apple" }>>;
  computer: z.ZodString;
  computers: z.ZodOptional<z.ZodNumber>;
}> = z.object({
  service: z.string().refine((value) => readRelayOrigin(value)?.origin === value),
  environmentId: z.string().refine(isRelayId),
  fingerprint: token,
  code: token,
  login: token,
  account: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[^\p{Cc}\p{Cf}]+$/u),
  provider: accountProviderSchema.optional(),
  computer: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[^\p{Cc}\p{Cf}]+$/u),
  computers: z.number().int().positive().max(999).optional(),
});
export type AddDeviceCode = z.infer<typeof addDeviceCodeSchema>;

/** Deep-link hostname in the QR code: `sigo://add?...`. */
const ADD_DEVICE_HOST = "add";

/** QR code payload: `sigo://add?s=&e=&k=&t=&l=&a=&p=&c=&n=` (short parameter names keep the QR code sparse and easy to scan). */
export function addDeviceLink(code: AddDeviceCode): string {
  const params = new URLSearchParams({
    s: code.service,
    e: code.environmentId,
    k: code.fingerprint,
    t: code.code,
    l: code.login,
    a: code.account,
  });
  if (code.provider) params.set("p", code.provider);
  params.set("c", code.computer);
  if (code.computers !== undefined) params.set("n", String(code.computers));
  return `${MOBILE_SCHEME}://${ADD_DEVICE_HOST}?${params.toString()}`;
}

/** Parse a scanned QR code or deep link; returns undefined if it is not an AddDevice link or has invalid fields. */
export function readAddDeviceLink(link: string): AddDeviceCode | undefined {
  let url: URL;
  try {
    url = new URL(link.trim());
  } catch {
    return;
  }
  if (url.protocol !== `${MOBILE_SCHEME}:` || url.hostname !== ADD_DEVICE_HOST) return;
  const read = (name: string) => url.searchParams.get(name) ?? undefined;
  const computers = read("n");
  const parsed = addDeviceCodeSchema.safeParse({
    service: read("s"),
    environmentId: read("e"),
    fingerprint: read("k"),
    code: read("t"),
    login: read("l"),
    account: read("a"),
    provider: read("p"),
    computer: read("c"),
    computers: computers === undefined ? undefined : Number(computers),
  });
  return parsed.success ? parsed.data : undefined;
}

function decodeBase64url(value: string): Uint8Array {
  const binary = atob(value.replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function encodeBase64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

/**
 * Environment public key fingerprint: SHA-256 of the raw P-256 public key (base64url-decoded pin),
 * encoded as base64url. Hashing is provided by the caller (node:crypto on Environment, noble on
 * mobile), keeping this function pure.
 */
export async function environmentKeyFingerprint(
  pin: string,
  sha256: (bytes: Uint8Array) => Uint8Array | Promise<Uint8Array>,
): Promise<string> {
  return encodeBase64url(await sha256(decodeBase64url(pin)));
}
