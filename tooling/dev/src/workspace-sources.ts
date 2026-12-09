import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

// Dev entrypoint runs workspace sources directly: `@sigo/<pkg>/<entry>` exports point to `./dist/<x>.js`,
// and each package's tsdown outputs `src/<x>.ts` 1-to-1 to `dist/<x>.js`, so this maps back to source.
// Editing contexts / packages needs no build step: Companion uses new code on restart and Vite HMR picks it up.

const TIERS = ["apps", "contexts", "packages"] as const;

/** Repository root: this file lives under `tooling/dev/src/`. */
export const repositoryRoot: string = resolve(import.meta.dirname, "../../..");

/** Package name -> package directory and runtime export targets. */
export type WorkspacePackages = ReadonlyMap<
  string,
  { directory: string; exports: Readonly<Record<string, string>> }
>;

/** Read package.json files across `apps/*`, `contexts/*`, and `packages/*` in the workspace. */
export function readWorkspacePackages(root: string = repositoryRoot): WorkspacePackages {
  const packages = new Map<string, { directory: string; exports: Record<string, string> }>();
  for (const tier of TIERS) {
    let names: string[];
    try {
      names = readdirSync(join(root, tier));
    } catch {
      // Directory missing: no packages in this tier.
      continue;
    }
    for (const name of names) {
      const directory = join(root, tier, name);
      const manifestPath = join(directory, "package.json");
      if (!existsSync(manifestPath)) continue;
      const manifest: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
      if (typeof manifest !== "object" || manifest === null) continue;
      const { name: packageName, exports } = manifest as { name?: unknown; exports?: unknown };
      if (typeof packageName !== "string" || !packageName.startsWith("@sigo/")) continue;
      const entries: Record<string, string> = {};
      if (typeof exports === "object" && exports !== null) {
        for (const [key, value] of Object.entries(exports)) {
          if (typeof value === "string") {
            entries[key] = value;
          } else if (
            value &&
            typeof value === "object" &&
            Object.keys(value).every(
              (condition) => condition === "types" || condition === "default",
            )
          ) {
            if (typeof value.default === "string") entries[key] = value.default;
          }
        }
      }
      packages.set(packageName, { directory, exports: entries });
    }
  }
  return packages;
}

const specifierPattern = /^(@sigo\/[^/]+)(\/.+)?$/;
const distEntry = /^\.\/dist\/(.+)\.js$/;

/**
 * Absolute source file path for `@sigo/<pkg>[/<entry>]`; returns undefined when the entry is not `./dist/*.js`
 * (e.g. `@sigo/web/assets`, css) or the source file does not exist, falling back to normal resolution.
 */
export function workspaceSource(
  packages: WorkspacePackages,
  specifier: string,
): string | undefined {
  const match = specifierPattern.exec(specifier);
  if (!match) return undefined;
  const [, name = "", subpath] = match;
  const entry = packages.get(name);
  const target = entry?.exports[subpath ? `.${subpath}` : "."];
  const dist = target && distEntry.exec(target);
  if (!entry || !dist) return undefined;
  const source = join(entry.directory, "src", `${dist[1]}.ts`);
  return existsSync(source) ? source : undefined;
}
