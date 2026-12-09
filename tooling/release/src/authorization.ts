import { createHash } from "node:crypto";

import { z } from "zod";

import { digestSchema, githubIdSchema } from "./artifact.ts";
import { shaSchema } from "./plan.ts";

const baselineSnapshotSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("verified"), sha: shaSchema, token: digestSchema }),
  z.object({ status: z.literal("reconcile"), sha: shaSchema, token: digestSchema }),
  z.object({ status: z.literal("empty"), sha: z.null(), token: digestSchema }),
]);

const releaseChecks = ["e2e", "e2e-real-core", "renderer-gpu"] as const;
const checkSchema = z.enum(releaseChecks);
const releasePlanSchema = z
  .object({
    candidate: shaSchema,
    baseline: baselineSnapshotSchema,
    verificationDigest: digestSchema,
    checks: z.array(checkSchema),
  })
  .superRefine(({ baseline, checks }, context) => {
    if (new Set(checks).size !== checks.length) {
      context.addIssue({ code: "custom", message: "Release checks must be unique" });
    }
    if (baseline.status !== "verified" && !releaseChecks.every((check) => checks.includes(check))) {
      context.addIssue({
        code: "custom",
        message: "Unverified production requires all release checks",
      });
    }
  });

const artifactSchema = z.object({
  id: githubIdSchema,
  digest: digestSchema,
  attempt: githubIdSchema,
});
const authorizationSchema = z.object({
  plan: releasePlanSchema,
  artifact: artifactSchema,
  run: githubIdSchema,
  workflow: shaSchema,
});

export type Authorization = z.infer<typeof authorizationSchema>;
export type ArtifactIdentity = z.infer<typeof artifactSchema>;
export type BaselineSnapshot = z.infer<typeof baselineSnapshotSchema>;

export function fingerprint(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function authorize(planValue: unknown, jobsValue: unknown, artifact: ArtifactIdentity) {
  const plan = releasePlanSchema.parse(planValue);
  if (artifact.attempt !== process.env["GITHUB_RUN_ATTEMPT"]) {
    throw new Error("The artifact must be built in this release attempt. Run a fresh release.");
  }
  const jobs = z
    .object({
      discovery: z.string(),
      e2e: z.string(),
      "e2e-real-core": z.string(),
      "renderer-gpu": z.string(),
    })
    .parse(jobsValue);
  const discovery = plan.checks.length > 0 ? "success" : "skipped";
  if (jobs.discovery !== discovery) throw new Error("Release discovery did not match the plan");
  for (const check of releaseChecks) {
    const required = plan.checks.includes(check) ? "success" : "skipped";
    if (jobs[check] !== required) throw new Error(`Release check ${check} must be ${required}`);
  }
  return authorizationSchema.parse({
    plan,
    artifact,
    run: process.env["GITHUB_RUN_ID"],
    workflow: process.env["GITHUB_WORKFLOW_SHA"],
  });
}

export function readAuthorization(
  json: string | undefined,
  sha: string,
  release: string,
  artifact: ArtifactIdentity,
): Authorization {
  if (!json) throw new Error("Release authorization is required");
  const authorization = authorizationSchema.parse(JSON.parse(json));
  if (
    authorization.plan.candidate !== sha ||
    authorization.run !== release ||
    authorization.run !== process.env["GITHUB_RUN_ID"] ||
    authorization.workflow !== process.env["GITHUB_WORKFLOW_SHA"] ||
    artifact.attempt !== process.env["GITHUB_RUN_ATTEMPT"] ||
    fingerprint(authorization.artifact) !== fingerprint(artifact)
  ) {
    throw new Error("Release authorization does not match the candidate, workflow, or artifact");
  }
  return authorization;
}
