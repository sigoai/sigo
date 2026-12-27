import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import type { ArtifactName } from "../harness/artifacts.ts";

// Which build output a Playwright run needs. Each artifact has one module that hands it to specs, so a spec needs the
// artifact when it imports that module, directly or through its fixtures.

/** Modules that read an artifact, by path from the repository root. */
const READERS: Readonly<Record<string, ArtifactName>> = {
  "tooling/tests/web-assets-config.ts": "web",
  "apps/server/test/service.ts": "workers",
  "tooling/tests/host-daemon-fixture.ts": "sigo",
};

/** Options of `playwright test` that take the next argument as their value. */
const VALUE_OPTIONS = new Set(
  `--add-reporter --browser -c --config -g --grep -G --grep-invert --global-timeout -j --workers --last-failed-file
  --max-failures --output --project --repeat-each --reporter --retries --run-agents --shard --test-list
  --test-list-invert --timeout --trace --tsconfig --ui-host --ui-port --update-source-method`.split(
    /\s+/,
  ),
);

/** The spec files that the command line selects. Playwright gives global setup no other access to the selection. */
export function selectedSpecs(argv: readonly string[], specs: readonly string[]): string[] {
  const filters = argv
    .filter((arg, index) => !arg.startsWith("-") && !VALUE_OPTIONS.has(argv[index - 1] ?? ""))
    .map((arg) => new RegExp(arg.replace(/(?::\d+){1,2}$/, ""), "i"));
  if (filters.length === 0) return [...specs];
  return specs.filter((spec) => filters.some((filter) => filter.test(spec)));
}

const IMPORT =
  /^(?:import|export)\s+(?!type\b)(?:[^;"']*?\sfrom\s+)?["'](\.[^"']+)["']|\bimport\(\s*["'](\.[^"']+)["']/gm;

/** The artifacts that `specs` read. */
export function artifactsUsedBy(root: string, specs: readonly string[]): Set<ArtifactName> {
  const readers = new Map(
    Object.entries(READERS).map(([path, artifact]) => [resolve(root, path), artifact]),
  );
  const used = new Set<ArtifactName>();
  const modules = new Set(specs);
  // A Set visits the entries added during the loop.
  for (const path of modules) {
    const artifact = readers.get(path);
    if (artifact) used.add(artifact);
    if (!/\.[jt]sx?$|\.mjs$/.test(path) || !existsSync(path)) continue;
    for (const [, statement, dynamic] of readFileSync(path, "utf8").matchAll(IMPORT)) {
      modules.add(resolve(dirname(path), statement ?? dynamic ?? ""));
    }
  }
  return used;
}
