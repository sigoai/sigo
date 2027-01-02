import { createHash } from "node:crypto";

import { z } from "zod";

import { digestSchema } from "./artifact.ts";
import { currentOrigin, originSchema, runIdSchema } from "./origin.ts";
import { releaseUnitSchema, shaSchema, shasSchema } from "./plan.ts";

const baselineSnapshotSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("verified"), shas: shasSchema, token: digestSchema }),
  z.object({ status: z.literal("reconcile"), shas: shasSchema, token: digestSchema }),
  z.object({ status: z.literal("empty"), shas: z.null(), token: digestSchema }),
]);

const releasePlanSchema = z.object({
  candidate: shaSchema,
  skipWorkspaceDrillsFor: shaSchema.optional(),
  acceptMissingCoverageFor: shaSchema.optional(),
  units: z.array(releaseUnitSchema).min(1),
  baseline: baselineSnapshotSchema,
});

const artifactSchema = z.object({
  id: runIdSchema,
  digest: digestSchema,
  attempt: runIdSchema,
});
const authorizationSchema = z.object({
  plan: releasePlanSchema,
  artifact: artifactSchema,
  origin: originSchema,
});

export type Authorization = z.infer<typeof authorizationSchema>;
export type ArtifactIdentity = z.infer<typeof artifactSchema>;
export type BaselineSnapshot = z.infer<typeof baselineSnapshotSchema>;

export function fingerprint(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function authorize(planValue: unknown, artifact: ArtifactIdentity) {
  const plan = releasePlanSchema.parse(planValue);
  const origin = currentOrigin();
  if (artifact.attempt !== origin.attempt) {
    throw new Error("The artifact must be built in this release attempt. Run a fresh release.");
  }
  return authorizationSchema.parse({ plan, artifact, origin });
}

export function readAuthorization(
  json: string | undefined,
  sha: string,
  release: string,
  artifact: ArtifactIdentity,
): Authorization {
  if (!json) throw new Error("Release authorization is required");
  const authorization = authorizationSchema.parse(JSON.parse(json));
  const origin = currentOrigin();
  if (
    authorization.plan.candidate !== sha ||
    [authorization.plan.skipWorkspaceDrillsFor, authorization.plan.acceptMissingCoverageFor].some(
      (approved) =>
        approved !== undefined &&
        (approved !== sha || process.env["GITHUB_EVENT_NAME"] !== "workflow_dispatch"),
    ) ||
    origin.run !== release ||
    artifact.attempt !== origin.attempt ||
    fingerprint(authorization.origin) !== fingerprint(origin) ||
    fingerprint(authorization.artifact) !== fingerprint(artifact)
  ) {
    throw new Error("Release authorization does not match the candidate, workflow, or artifact");
  }
  return authorization;
}
