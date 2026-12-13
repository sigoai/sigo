import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { verifyChannelKeyCertificate } from "@sigo/relay/contract";
import { expect, test } from "vitest";

import { loadEnvironmentId, loadRelayIdentity, readEnvironmentChannelKeys } from "../server.ts";

test("rotates the static channel key before expiration and keeps the prior key usable across restarts", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sigo-channel-key-"));
  try {
    const environmentId = loadEnvironmentId(directory);
    const identity = await loadRelayIdentity(directory);
    const now = 1_800_000_000_000;
    const input = { directory, environmentId, identity };
    const first = await readEnvironmentChannelKeys(input, now);
    expect(first.current.certificate.notAfter).toBe(1_802_592_000_000);
    expect((await readEnvironmentChannelKeys(input, now)).current.certificate).toEqual(
      first.current.certificate,
    );

    const rotatingAt = first.current.certificate.notAfter - 12 * 60 * 60_000;
    const [rotated, concurrent] = await Promise.all([
      readEnvironmentChannelKeys(input, rotatingAt),
      readEnvironmentChannelKeys(input, rotatingAt),
    ]);
    expect(rotated.current.certificate.publicKey).not.toBe(first.current.certificate.publicKey);
    expect(concurrent.current.certificate).toEqual(rotated.current.certificate);
    expect(rotated.previous?.certificate).toEqual(first.current.certificate);

    const verified = await verifyChannelKeyCertificate(first.current.certificate, {
      environmentId,
      identityPin: identity.publicKey,
      now: rotatingAt,
    });
    if (!verified || !rotated.previous) throw new Error("Missing previous channel key");
    const peer = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, [
      "deriveBits",
    ]);
    const hostSecret = await crypto.subtle.deriveBits(
      { name: "ECDH", public: peer.publicKey },
      rotated.previous.privateKey,
      256,
    );
    const clientSecret = await crypto.subtle.deriveBits(
      { name: "ECDH", public: verified.publicKey },
      peer.privateKey,
      256,
    );
    expect(hostSecret).toEqual(clientSecret);
    const expired = await readEnvironmentChannelKeys(input, first.current.certificate.notAfter);
    expect(expired.current.certificate).toEqual(rotated.current.certificate);
    expect(expired.previous).toBeUndefined();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
