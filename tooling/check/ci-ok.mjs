import { readFileSync } from "node:fs";
import { join } from "node:path";

import { planCi, plannedSigoBinPlatforms } from "./ci-scope.mjs";
import { plannedMatrices } from "./ci-shard-plan.mjs";

function requireValidJobs(jobs, knownJobs) {
  if (
    !Array.isArray(jobs) ||
    new Set(jobs).size !== jobs.length ||
    jobs.some((job) => !knownJobs.includes(job))
  ) {
    throw new Error("Expected a list of unique, recognized planned jobs");
  }
  if (!jobs.includes("static")) throw new Error("The plan must include static");
  const sigoBinPlatforms = plannedSigoBinPlatforms(jobs);
  if (sigoBinPlatforms.length > 0 && !jobs.includes("sigo-bin")) {
    throw new Error("The plan must include sigo-bin when binary consumer jobs are selected");
  }
  if (jobs.includes("sigo-bin") && sigoBinPlatforms.length === 0) {
    throw new Error("sigo-bin requires at least one binary consumer job in the plan");
  }
}

function requireSuccessfulShards(job, shards, directory, candidate) {
  return shards.flatMap((shard) => {
    const path = join(directory, `ci-shard-${job}-${shard}`, "sha");
    try {
      if (readFileSync(path, "utf8").trim() === candidate) return [];
      return [`${job}/${shard}: success proof has the wrong SHA`];
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      return [`${job}/${shard}: missing success proof`];
    }
  });
}

function main() {
  const {
    PLANNED_JOBS,
    CI_RESULTS,
    CI_WEB_SHARDS = "1",
    CI_SHARD_PROOFS = "",
    GITHUB_SHA = "",
  } = process.env;
  const results = JSON.parse(CI_RESULTS);
  const planner = results?.plan?.result ?? "missing";
  if (planner !== "success") throw new Error(`plan: ${planner}, expected success`);
  const jobs = JSON.parse(PLANNED_JOBS ?? "null");
  const { jobs: knownJobs } = planCi({ event: "schedule", labels: [], files: null });
  requireValidJobs(jobs, knownJobs);
  const required = ["plan", ...jobs];
  const problems = [...new Set([...required, ...Object.keys(results)])].flatMap((job) => {
    const expected = required.includes(job) ? "success" : "skipped";
    const actual = results[job]?.result ?? "missing";
    return actual === expected ? [] : [`${job}: ${actual}, expected ${expected}`];
  });
  if (problems.length) throw new Error(problems.join("\n"));

  const matrices = {
    ...plannedMatrices(CI_WEB_SHARDS),
    ...(jobs.includes("sigo-bin") ? { "sigo-bin": plannedSigoBinPlatforms(jobs) } : {}),
  };
  const matrixJobs = jobs.filter((job) => Object.hasOwn(matrices, job));
  if (matrixJobs.length && (!CI_SHARD_PROOFS || !/^[a-f0-9]{40}$/.test(GITHUB_SHA))) {
    throw new Error("Expected a candidate SHA and proof directory for planned matrix jobs");
  }
  const missingProofs = matrixJobs.flatMap((job) =>
    requireSuccessfulShards(job, matrices[job], CI_SHARD_PROOFS, GITHUB_SHA),
  );
  if (missingProofs.length) throw new Error(missingProofs.join("\n"));
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
