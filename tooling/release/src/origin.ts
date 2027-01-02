// What builds and deploys a release: a run of a GitHub workflow on `main`, or a maintainer's Mac (ADR-0138).
import { z } from "zod";

import { shaSchema } from "./plan.ts";

const githubIdSchema = z.string().regex(/^[1-9][0-9]*$/u, "expected a positive GitHub ID");
const localIdSchema = z.string().regex(/^local-\d{8}-\d{6}$/u, "expected a local release ID");

/** Names a run, its artifact or its attempt. A release from a Mac uses one ID for the run and the artifact. */
export const runIdSchema = z.union([githubIdSchema, localIdSchema]);

const githubOriginSchema = z.strictObject({
  repository: z.literal("sigoai/sigo"),
  ref: z.literal("refs/heads/main"),
  workflowRef: z.enum([
    "sigoai/sigo/.github/workflows/ci.yml@refs/heads/main",
    "sigoai/sigo/.github/workflows/release.yml@refs/heads/main",
  ]),
  workflowSha: shaSchema,
  run: githubIdSchema,
  attempt: githubIdSchema,
});

/** Nothing is retried in place on a Mac: every start of the command is a new run. */
const localOriginSchema = z.strictObject({
  repository: z.literal("sigoai/sigo"),
  run: localIdSchema,
  attempt: z.literal("1"),
});

export const originSchema = z.union([githubOriginSchema, localOriginSchema]);
export type Origin = z.infer<typeof originSchema>;

/** The run that this process belongs to. `attempt` names the attempt that built the artifact. */
export function currentOrigin(attempt?: string): Origin {
  const local = process.env["SIGO_LOCAL_RELEASE"];
  if (local !== undefined) {
    if (process.env["GITHUB_ACTIONS"]) throw new Error("A GitHub run cannot be a local release");
    return localOriginSchema.parse({
      repository: "sigoai/sigo",
      run: local,
      attempt: attempt ?? "1",
    });
  }
  return githubOriginSchema.parse({
    repository: process.env["GITHUB_REPOSITORY"],
    ref: process.env["GITHUB_REF"],
    workflowRef: process.env["GITHUB_WORKFLOW_REF"],
    workflowSha: process.env["GITHUB_WORKFLOW_SHA"],
    run: process.env["GITHUB_RUN_ID"],
    attempt: attempt ?? process.env["GITHUB_RUN_ATTEMPT"],
  });
}
