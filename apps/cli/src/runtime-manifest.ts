import { createPublicKey, verify } from "node:crypto";

import { z } from "zod";

export const runtimeVersionSchema = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$/);
export const runtimeKeySchema = z.base64url().length(43);
const runtimeArtifactSchema = z.strictObject({
  platform: z.enum(["darwin", "linux"]),
  arch: z.enum(["arm64", "x64"]),
  bytes: z
    .number()
    .int()
    .positive()
    .max(512 * 1024 * 1024),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
export const runtimeManifestSchema = z
  .strictObject({
    version: runtimeVersionSchema,
    artifacts: z.array(runtimeArtifactSchema).min(1).max(4),
  })
  .check((context) => {
    const targets = context.value.artifacts.map(({ platform, arch }) => `${platform}-${arch}`);
    if (new Set(targets).size !== targets.length)
      context.issues.push({
        code: "custom",
        input: context.value,
        message: "Repeated runtime target.",
      });
  });
export type RuntimeArtifact = z.infer<typeof runtimeArtifactSchema>;

const envelopeSchema = z.strictObject({
  payload: z.base64url().min(1).max(8192),
  signature: z.base64url().length(86),
});

export function verifyRuntimeManifest(input: unknown, key: string) {
  const envelope = envelopeSchema.safeParse(input);
  const pin = runtimeKeySchema.safeParse(key);
  if (!envelope.success || !pin.success)
    throw new Error("Invalid Sigo release signature envelope.");
  const payload = Buffer.from(envelope.data.payload, "base64url");
  const publicKey = createPublicKey({
    format: "jwk",
    key: { kty: "OKP", crv: "Ed25519", x: pin.data },
  });
  if (!verify(null, payload, publicKey, Buffer.from(envelope.data.signature, "base64url")))
    throw new Error("The Sigo release signature did not match.");
  return runtimeManifestSchema.parse(JSON.parse(payload.toString("utf8")));
}

export function compareRuntimeVersions(left: string, right: string): number {
  const a = runtimeVersionSchema.parse(left).split(".");
  const b = runtimeVersionSchema.parse(right).split(".");
  for (const [index, part] of a.entries()) {
    const difference = Number(part) - Number(b[index]);
    if (difference !== 0) return difference;
  }
  return 0;
}

export function runtimeArtifactPath(
  version: string,
  artifact: Pick<RuntimeArtifact, "platform" | "arch">,
) {
  return `/cli/releases/${version}/sigo-${artifact.platform}-${artifact.arch}`;
}
