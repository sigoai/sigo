// Terminology guard for D1 migrations (ADR-0056, SIGO-629). `pnpm check` covers it through
// `tooling/tests/terminology.test.mjs`; `pnpm terms:check` and `pnpm check:affected` (migration changes) run it directly.
// JS/TS sources are covered by the `sigo/terminology` oxlint rule; both share tooling/terminology-rule.mjs.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { migrationTerminologyViolations } from "../terminology-rule.mjs";

export const MIGRATION_DIRS = ["apps/server/migrations"];

/** Return violation messages for every D1 migration under `cwd`. */
export function checkMigrationTerminology(cwd, dirs = MIGRATION_DIRS) {
  const violations = [];
  for (const dir of dirs) {
    for (const name of readdirSync(path.join(cwd, dir)).toSorted()) {
      if (!name.endsWith(".sql")) continue;
      const sql = readFileSync(path.join(cwd, dir, name), "utf8");
      for (const message of migrationTerminologyViolations(name, sql)) {
        violations.push(`${dir}/${message}`);
      }
    }
  }
  return violations;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const violations = checkMigrationTerminology(process.cwd());
  for (const message of violations) process.stderr.write(`${message}\n`);
  process.exitCode = violations.length > 0 ? 1 : 0;
}
