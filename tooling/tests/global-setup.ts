import { readdirSync } from "node:fs";
import { basename, join, matchesGlob } from "node:path";
import { fileURLToPath } from "node:url";

import type { FullConfig } from "@playwright/test";

import { requireCurrentArtifacts } from "../harness/artifacts.ts";
import { artifactsUsedBy, selectedSpecs } from "./artifact-selection.ts";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

function specFiles({ projects }: FullConfig): string[] {
  const matches = (patterns: FullConfig["projects"][number]["testMatch"], file: string) =>
    [patterns]
      .flat()
      .some((pattern) =>
        typeof pattern === "string" ? matchesGlob(basename(file), pattern) : pattern.test(file),
      );
  const files = projects.flatMap(({ testDir, testMatch, testIgnore }) =>
    readdirSync(testDir)
      .map((name) => join(testDir, name))
      .filter((file) => matches(testMatch, file) && !matches(testIgnore, file)),
  );
  return [...new Set(files)];
}

/** Fails the run before its first test when the selected specs would test an old build. */
export default async function checkArtifacts(config: FullConfig) {
  // Each CI job builds its artifacts, or downloads them from a job of the same commit, right before it runs specs.
  if (process.env.CI) return;
  // An editor starts Playwright with another command, which does not name the specs.
  const [, , command, ...args] = process.argv;
  const used = artifactsUsedBy(
    REPO_ROOT,
    selectedSpecs(command === "test" ? args : [], specFiles(config)),
  );
  // The person chose this binary.
  if (process.env.SIGO_TEST_CLI) used.delete("sigo");
  await requireCurrentArtifacts(used);
}
