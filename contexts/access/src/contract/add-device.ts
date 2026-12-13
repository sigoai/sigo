import { accountProviderSchema, MOBILE_SCHEME } from "@sigo/accounts/contract";
import { isRelayId, readRelayOrigin } from "@sigo/relay/contract";
import { z } from "zod";

import { deviceKindSchema, deviceLabelSchema, proofSchema, token } from "./proof.ts";

// AddDeviceTicket: one-time credential issued locally by the Environment and redeemed by scanning ("Add phone" QR code).

/** QR code is valid for 5 minutes. */
export const ADD_DEVICE_TICKET_LIFETIME_MS: number = 5 * 60 * 1000;

/**
 * `/api/ticket`: the scanning device presents an AddDeviceTicket and a `ticket`-purpose
 * proof-of-possession inside the E2EE tunnel. Redemption counts as pre-approved: regardless of
 * AccessPolicy, the device immediately becomes a confirmed TrustedDevice and receives an AccessSession
 * (200 `{ trusted: true }`). Returns 403 `invalid_ticket` if missing, used, or expired, or 403
 * `device_revoked` if revoked locally (ticket is not consumed).
 */
export const ticketRedemptionSchema: z.ZodObject<{
  challenge: z.ZodString;
  key: z.ZodObject<{
    kty: z.ZodLiteral<"EC">;
    crv: z.ZodLiteral<"P-256">;
    x: z.ZodString;
    y: z.ZodString;
  }>;
  signature: z.ZodString;
  ticket: z.ZodString;
  device: z.ZodOptional<typeof deviceLabelSchema>;
}> = proofSchema.extend({ ticket: token, device: deviceLabelSchema.optional() });
export const channelTicketSchema: z.ZodObject<
  { ticket: z.ZodString; device: z.ZodOptional<typeof deviceLabelSchema> },
  z.core.$strict
> = ticketRedemptionSchema.pick({ ticket: true, device: true }).strict();
export type ChannelTicket = z.infer<typeof channelTicketSchema>;
export type TicketRedemption = z.infer<typeof ticketRedemptionSchema>;
export type TicketRejection = "invalid_ticket" | "device_revoked";

/** Environment checks a ticket it issued locally: waiting to be scanned, redeemed by a device, or expired (including cancelled). */
export const ticketStatusSchema: z.ZodDiscriminatedUnion<
  [
    z.ZodObject<{ state: z.ZodLiteral<"waiting">; expiresAt: z.ZodNumber }>,
    z.ZodObject<{
      state: z.ZodLiteral<"redeemed">;
      device: z.ZodObject<{
        name: z.ZodNullable<z.ZodString>;
        kind: z.ZodNullable<typeof deviceKindSchema>;
      }>;
    }>,
    z.ZodObject<{ state: z.ZodLiteral<"expired"> }>,
  ],
  "state"
> = z.discriminatedUnion("state", [
  z.object({ state: z.literal("waiting"), expiresAt: z.number().int() }),
  z.object({
    state: z.literal("redeemed"),
    device: z.object({ name: z.string().nullable(), kind: deviceKindSchema.nullable() }),
  }),
  z.object({ state: z.literal("expired") }),
]);
export type TicketStatus = z.infer<typeof ticketStatusSchema>;

/**
 * Contents of the AddDevice QR code: Service, Environment, Environment public key fingerprint
 * (`environmentKeyFingerprint`), AddDeviceTicket, one-time Account login handoff credential, and
 * display fields (Account name, sign-in provider, Computer name, and Computer count) shown on the
 * scanner's confirmation page. Display fields only help the user recognize "is this my computer" and
 * play no part in trust decisions.
 */
export const addDeviceCodeSchema: z.ZodObject<{
  service: z.ZodString;
  environmentId: z.ZodString;
  fingerprint: z.ZodString;
  ticket: z.ZodString;
  login: z.ZodString;
  account: z.ZodString;
  provider: z.ZodOptional<z.ZodEnum<{ github: "github"; google: "google"; apple: "apple" }>>;
  computer: z.ZodString;
  computers: z.ZodOptional<z.ZodNumber>;
}> = z.object({
  service: z.string().refine((value) => readRelayOrigin(value)?.origin === value),
  environmentId: z.string().refine(isRelayId),
  fingerprint: token,
  ticket: token,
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
    t: code.ticket,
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
    ticket: read("t"),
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
