import { sign } from "node:crypto";

import { verifyChannelKeyCertificate } from "@sigo/relay/contract";
import { expect, test } from "vitest";

import { createEnvironment } from "./environments.ts";

test("verifies a canonical P-256 channel certificate against the pinned identity, target, version and expiry", async () => {
  const identity = createEnvironment();
  const { publicKey } = createEnvironment();
  const now = 1_800_000_000_000;
  const notAfter = now + 30 * 86_400_000;
  const signed = (protocolVersion: number) => ({
    environmentId: identity.id,
    protocolVersion,
    publicKey,
    notAfter,
    signature: sign(
      "sha256",
      Buffer.from(
        `Sigo channel key certificate\0${identity.id}\0${protocolVersion}\0${publicKey}\0${notAfter}`,
      ),
      { key: identity.signingKey, dsaEncoding: "ieee-p1363" },
    ).toString("base64url"),
  });
  const target = { environmentId: identity.id, identityPin: identity.publicKey, now };
  const certificate = signed(2);

  const verified = await verifyChannelKeyCertificate(certificate, target);
  if (!verified) throw new Error("Expected a verified channel key.");
  expect(verified.publicKey.algorithm).toEqual({
    name: "ECDH",
    namedCurve: "P-256",
  });
  const raw = await crypto.subtle.exportKey("raw", verified.publicKey);
  if (!(raw instanceof ArrayBuffer)) throw new Error("Expected an uncompressed public key.");
  expect(Buffer.from(raw).toString("base64url")).toBe(publicKey);
  expect(
    await verifyChannelKeyCertificate(certificate, { ...target, identityPin: publicKey }),
  ).toBeUndefined();
  expect(
    await verifyChannelKeyCertificate(certificate, {
      ...target,
      environmentId: createEnvironment().id,
    }),
  ).toBeUndefined();
  expect(await verifyChannelKeyCertificate(signed(1), target)).toBeUndefined();
  expect(
    await verifyChannelKeyCertificate(certificate, { ...target, now: notAfter }),
  ).toBeUndefined();
});
