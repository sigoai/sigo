import { createReadOnlyGitRunner, type ReadOnlyGitRunner } from "@sigo/environment/server";
import type { ConditionReading, RepositoryConditionPort } from "@sigo/routines/server";

const REPOSITORY_CONDITION_TIMEOUT_MS = 5_000;

export interface LocalRepositoryConditionPortOptions {
  readonly git?: ReadOnlyGitRunner | undefined;
  readonly timeoutMs?: number | undefined;
}

function isNoUpstreamGitError(stderr: string): boolean {
  return /no upstream|does not point to a branch|unknown revision/i.test(stderr);
}

function unavailableConditionReading(
  metric: string,
  repoPath: string,
  reason: string,
  checkedAt: number,
): ConditionReading {
  return {
    value: null,
    fingerprint: null,
    summary: `Repository ${metric} unavailable (${reason}) in ${repoPath}`,
    details: { unavailable: true, reason },
    checkedAt,
  };
}

/** Default local read-only Git condition reader (zero LLM calls, zero writes, hardened runner). */
export function createLocalRepositoryConditionPort(
  now: () => number,
  options: LocalRepositoryConditionPortOptions = {},
): RepositoryConditionPort {
  const git =
    options.git ??
    createReadOnlyGitRunner({ timeoutMs: options.timeoutMs ?? REPOSITORY_CONDITION_TIMEOUT_MS });
  return {
    async readRepositoryCondition({ repoPath, metric }): Promise<ConditionReading> {
      const checkedAt = now();
      if (metric === "dirty_files") {
        const result = await git.run(["status", "--porcelain"], repoPath);
        if (!result.ok) {
          return unavailableConditionReading(metric, repoPath, result.reason, checkedAt);
        }
        const count = result.stdout.split("\n").filter((line) => line.trim().length > 0).length;
        return {
          value: count,
          fingerprint: String(count),
          summary: `${count} modified ${count === 1 ? "file" : "files"} in ${repoPath}`,
          checkedAt,
        };
      }
      if (metric === "behind_count") {
        const result = await git.run(["rev-list", "--count", "HEAD..@{u}"], repoPath);
        let count = 0;
        if (result.ok) {
          const parsed = Number.parseInt(result.stdout.trim(), 10);
          if (Number.isFinite(parsed) && parsed >= 0) count = parsed;
        } else if (result.reason === "failed" && isNoUpstreamGitError(result.stderr)) {
          // Branch may not have an upstream tracking branch configured yet.
          count = 0;
        } else {
          return unavailableConditionReading(metric, repoPath, result.reason, checkedAt);
        }
        return {
          value: count,
          fingerprint: String(count),
          summary: `${count} commits behind upstream in ${repoPath}`,
          checkedAt,
        };
      }
      if (metric === "branch_changed") {
        const result = await git.run(["rev-parse", "--abbrev-ref", "HEAD"], repoPath);
        if (!result.ok) {
          return unavailableConditionReading(metric, repoPath, result.reason, checkedAt);
        }
        const branch = result.stdout.trim();
        if (branch.length === 0) {
          return unavailableConditionReading(metric, repoPath, "failed", checkedAt);
        }
        return {
          value: null,
          fingerprint: branch,
          summary: `Current branch is ${branch}`,
          checkedAt,
        };
      }
      // `ci_failed` / `open_prs` fall back to 0 locally when no remote status probe is attached.
      return {
        value: 0,
        fingerprint: "0",
        summary: `${metric} = 0`,
        checkedAt,
      };
    },
  };
}
