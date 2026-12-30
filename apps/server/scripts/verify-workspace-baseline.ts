import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { createReadStream, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import {
  checkScope,
  envelope,
  identity,
  verifiedBaseline,
} from "../src/workspace-operator-schema.ts";

const hash = z.string().regex(/^[a-f0-9]{64}$/u);
const policySchema = z.strictObject({
  environment: z.string().min(1),
  workspaceId: z.string().min(1),
  operator: z.string().min(1),
  operatorKey: z.base64url(),
  verifier: z.string().min(1),
  verifierKey: z.base64url(),
  candidate: z.string().regex(/^[a-f0-9]{40}$/u),
  exportDigest: hash,
  incidentId: z.uuid(),
  operationId: z.uuid(),
  expiresAt: z.int().positive(),
});
const restoredExport = z.strictObject({
  environment: z.string().min(1),
  workspaceId: z.string().min(1),
  grantDigest: hash,
  registry: hash,
  objects: hash,
  files: hash,
});
const manifestSchema = restoredExport.extend({
  version: z.literal(1),
  restore: hash,
});

const restoreSchema = restoredExport.extend({
  candidate: policySchema.shape.candidate,
  result: z.literal("verified"),
});

async function fileDigest(path: string) {
  const digest = createHash("sha256");
  let bytes = 0;
  for await (const chunk of createReadStream(path)) {
    digest.update(chunk);
    bytes += chunk.length;
  }
  if (!bytes) throw new Error("Empty export component");
  return digest.digest("hex");
}

// Both the policy and the restored export are provisioned independently of the request.
// The caller supplies only the exact operator-signed statement, never paths or key material.
export async function verifyBaseline(request: unknown, root: string, clock = Date.now) {
  const body = envelope.omit({ approval: true }).parse(request);
  const s = verifiedBaseline.parse(JSON.parse(body.statement));
  const policy = policySchema.parse(JSON.parse(readFileSync(join(root, "policy.json"), "utf8")));
  checkScope(s, policy.environment, clock());
  if (
    s.workspaceId !== policy.workspaceId ||
    s.candidate !== policy.candidate ||
    s.exportDigest !== policy.exportDigest ||
    s.incidentId !== policy.incidentId ||
    s.operationId !== policy.operationId ||
    s.operator !== policy.operator ||
    s.approver !== policy.verifier ||
    s.operator === s.approver ||
    s.expiresAt > policy.expiresAt ||
    policy.operatorKey === policy.verifierKey
  )
    throw new Error("Enrollment outside the reviewed policy");

  const operator = createPublicKey({
    format: "jwk",
    key: { kty: "OKP", crv: "Ed25519", x: policy.operatorKey },
  });
  const message = Buffer.from(body.statement);
  if (!verify(null, message, operator, Buffer.from(body.signature, "base64")))
    throw new Error("Invalid operator signature");

  const manifestBytes = readFileSync(join(root, "manifest.json"));
  if (createHash("sha256").update(manifestBytes).digest("hex") !== policy.exportDigest)
    throw new Error("Export manifest changed");
  const manifest = manifestSchema.parse(JSON.parse(manifestBytes.toString("utf8")));
  if (
    manifest.environment !== s.environment ||
    manifest.workspaceId !== s.workspaceId ||
    manifest.grantDigest !== s.grantDigest
  )
    throw new Error("Export does not match the enrollment");
  const components = [
    ["grants.json", manifest.grantDigest],
    ["registry.sql", manifest.registry],
    ["objects.tar", manifest.objects],
    ["files.tar", manifest.files],
  ] as const;
  for (const [file, expected] of components) {
    if ((await fileDigest(join(root, file))) !== expected)
      throw new Error("Export component changed");
  }

  const report = readFileSync(join(root, "restore.json"));
  if (createHash("sha256").update(report).digest("hex") !== manifest.restore)
    throw new Error("Restore report changed");
  const restored = restoreSchema.parse(JSON.parse(report.toString("utf8")));
  if (
    restored.candidate !== s.candidate ||
    restored.environment !== s.environment ||
    restored.workspaceId !== s.workspaceId ||
    restored.grantDigest !== s.grantDigest ||
    restored.registry !== manifest.registry ||
    restored.objects !== manifest.objects ||
    restored.files !== manifest.files
  )
    throw new Error("Restore report does not match the export");

  const keyPath = join(root, "verifier.pem");
  if (statSync(keyPath).mode & 0o077) throw new Error("Verifier key must be private");
  const key = createPrivateKey(readFileSync(keyPath));
  if (
    key.asymmetricKeyType !== "ed25519" ||
    createPublicKey(key).export({ format: "jwk" }).x !== policy.verifierKey
  )
    throw new Error("Unexpected verifier key");
  checkScope(s, policy.environment, clock());
  const approval = sign(null, message, key).toString("base64");
  const registration = identity.parse({
    role: "baseline-verifier",
    publicKey: policy.verifierKey,
    statementDigest: createHash("sha256").update(message).digest("hex"),
  });
  return { envelope: { ...body, approval }, registration };
}

if (import.meta.main) {
  try {
    const root = z.string().startsWith("/").parse(process.env["SIGO_BASELINE_ROOT"]);
    const result = await verifyBaseline(JSON.parse(readFileSync(0, "utf8")), root);
    process.stdout.write(JSON.stringify(result));
  } catch {
    console.error(
      "Enrollment rejected. Check the signed request, policy, export and verifier key.",
    );
    process.exitCode = 1;
  }
}
