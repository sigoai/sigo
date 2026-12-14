import { expect, test } from "vitest";

import { acceptResponder, createMemoryCarrierPair } from "../src/index.ts";
import { vector } from "./noise-vector.ts";

function fromHex(hex: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(hex.match(/../g) ?? [], (byte) => Number.parseInt(byte, 16));
}

test("accepts an independently generated v2 first-flight vector", async () => {
  const point = fromHex(vector.hostPoint);
  const algorithm = { name: "ECDH", namedCurve: "P-256" };
  const base64url = (bytes: Uint8Array) =>
    btoa(String.fromCharCode(...bytes))
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replace(/=+$/, "");
  const [publicKey, privateKey] = await Promise.all([
    crypto.subtle.importKey("raw", point, algorithm, true, []),
    crypto.subtle.importKey(
      "jwk",
      {
        kty: "EC",
        crv: "P-256",
        x: base64url(point.subarray(1, 33)),
        y: base64url(point.subarray(33)),
        d: base64url(new Uint8Array(32).map((_, index) => Number(index === 31))),
      },
      algorithm,
      false,
      ["deriveBits"],
    ),
  ]);
  const [client, host] = createMemoryCarrierPair();
  const incoming = new Promise<Uint8Array>((resolve) => client.onMessage(resolve));
  const responder = acceptResponder(host, {
    environmentKey: { environmentId: "vector-a", publicKey, privateKey },
    verifyDevice(publicKey) {
      expect(publicKey).toEqual(fromHex(vector.devicePoint));
      return "trusted";
    },
    earlyOperations: new Map([
      [
        "read",
        ({ payload, replayable }) => {
          expect(payload).toEqual(Uint8Array.of(0x10, 0x20));
          expect(replayable).toBe(true);
          return Uint8Array.of(0xa0, 0xb0);
        },
      ],
    ]),
  });
  await client.open();
  await client.send(fromHex(vector.first));
  const session = await responder;
  expect((await incoming).length).toBe(vector.second.length / 2);
  client.close();
  await expect(session.authenticated).rejects.toBeInstanceOf(Error);
});
