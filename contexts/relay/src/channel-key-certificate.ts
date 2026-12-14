import { z } from "zod";

import { decodeBase64Url, verifyEnvironmentSignature } from "./environment-signature.ts";

export const CHANNEL_KEY_PROTOCOL_VERSION = 2;
export const CHANNEL_KEY_CERTIFICATE_LIFETIME_MS: number = 30 * 86_400_000;
const MAX_CLOCK_SKEW_MS = 5 * 60_000;

/** Unpadded base64url of an uncompressed SEC1 P-256 point and a 64-byte ECDSA P1363 signature. */
export const channelKeyCertificateSchema: z.ZodObject<
  {
    environmentId: z.ZodGUID;
    protocolVersion: z.ZodNumber;
    publicKey: z.ZodString;
    notAfter: z.ZodNumber;
    signature: z.ZodString;
  },
  z.core.$strict
> = z.strictObject({
  environmentId: z.guid(),
  protocolVersion: z.number().int().positive(),
  publicKey: z.string().regex(/^B[A-Za-z0-9_-]{85}[AEIMQUYcgkosw048]$/),
  notAfter: z.number().int().positive(),
  signature: z.string().regex(/^[A-Za-z0-9_-]{85}[AQgw]$/),
});

export type ChannelKeyCertificate = z.infer<typeof channelKeyCertificateSchema>;

type CertificatePayload = Omit<ChannelKeyCertificate, "signature">;

/** UTF-8, NUL-delimited, with decimal protocol version and Unix time in milliseconds. */
export function channelKeyCertificateMessage(payload: CertificatePayload): string {
  const { environmentId, protocolVersion, publicKey, notAfter } = payload;
  return `Sigo channel key certificate\0${environmentId}\0${protocolVersion}\0${publicKey}\0${notAfter}`;
}

/** Accept a certified static ECDH key only for the expected identity, Environment and protocol. */
export async function verifyChannelKeyCertificate(
  value: unknown,
  target: { environmentId: string; identityPin: string; now?: number },
): Promise<{ certificate: ChannelKeyCertificate; publicKey: CryptoKey } | undefined> {
  const parsed = channelKeyCertificateSchema.safeParse(value);
  if (!parsed.success) return;
  const certificate = parsed.data;
  const now = target.now ?? Date.now();
  const { environmentId, protocolVersion, notAfter, signature } = certificate;
  if (
    !Number.isFinite(now) ||
    environmentId !== target.environmentId ||
    protocolVersion !== CHANNEL_KEY_PROTOCOL_VERSION ||
    notAfter <= now ||
    notAfter > now + CHANNEL_KEY_CERTIFICATE_LIFETIME_MS + MAX_CLOCK_SKEW_MS ||
    !(await verifyEnvironmentSignature(
      target.identityPin,
      signature,
      channelKeyCertificateMessage(certificate),
    ))
  ) {
    return;
  }
  const point = decodeBase64Url(certificate.publicKey);
  if (point[0] !== 4) return;
  try {
    const publicKey = await crypto.subtle.importKey(
      "raw",
      point,
      { name: "ECDH", namedCurve: "P-256" },
      true,
      [],
    );
    return { certificate, publicKey };
  } catch {
    // An identity signature does not make an invalid curve point usable.
    return;
  }
}
