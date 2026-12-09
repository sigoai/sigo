import { readFileSync } from "node:fs";
import { join } from "node:path";

import { plannedShardIds } from "./ci-shard-plan.mjs";

const directory = process.env.RELEASE_SHARD_PROOFS;
const { candidate, checks } = JSON.parse(process.env.RELEASE_PLAN ?? "null");
const attempt = process.env.GITHUB_RUN_ATTEMPT;
if (
  !/^[1-9][0-9]*$/u.test(attempt) ||
  !/^[0-9a-f]{40}$/u.test(candidate) ||
  !Array.isArray(checks)
) {
  throw new Error("Expected a release plan and exact workflow attempt");
}
const matrices = plannedShardIds();

for (const check of checks) {
  if (!Object.hasOwn(matrices, check)) continue;
  for (const shard of matrices[check]) {
    if (!directory) throw new Error("Missing release shard proof directory");
    const path = join(directory, `ci-shard-release-${attempt}-${check}-${shard}`, "sha");
    if (readFileSync(path, "utf8").trim() !== candidate) {
      throw new Error(`Release shard ${check}/${shard} did not verify ${candidate}`);
    }
  }
}
