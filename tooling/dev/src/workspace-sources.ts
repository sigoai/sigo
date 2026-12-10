import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

// Dev entrypoint runs workspace sources directly: `@sigo/<pkg>/<entry>` exports declare a `@sigo/source`
// condition pointing to `./src/<x>.ts` alongside `import` pointing to `./dist/<x>.js`.
// Editing contexts / packages needs no build step: Companion uses new code on restart and Vite HMR picks it up.

const TIERS = ["apps", "contexts", "packages"] as const;

/** Repository root: this file lives under `tooling/dev/src/`. */
export const repositoryRoot: string = resolve(import.meta.dirname, "../../..");

/** Export target recorded from a workspace package manifest. */
export type WorkspaceExportTarget = string | { readonly source?: string; readonly import?: string };

/** Package name -> package directory and declared exports. */
export type WorkspacePackages = ReadonlyMap<
  string,
  { directory: string; exports: Readonly<Record<string, WorkspaceExportTarget>> }
>;

function parseExportTarget(value: unknown): WorkspaceExportTarget | undefined {
  if (typeof value === "string") return value;
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as { "@sigo/source"?: unknown; source?: unknown; import?: unknown };
  const target: { source?: string; import?: string } = {};
  const sourcePath =
    typeof record["@sigo/source"] === "string"
      ? record["@sigo/source"]
      : typeof record.source === "string"
        ? record.source
        : undefined;
  if (sourcePath !== undefined) target.source = sourcePath;
  if (typeof record.import === "string") target.import = record.import;
  return target.source !== undefined || target.import !== undefined ? target : undefined;
}

/** Read package.json files across `apps/*`, `contexts/*`, and `packages/*` in the workspace. */
export function readWorkspacePackages(root: string = repositoryRoot): WorkspacePackages {
  const packages = new Map<
    string,
    { directory: string; exports: Record<string, WorkspaceExportTarget> }
  >();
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
      const entries: Record<string, WorkspaceExportTarget> = {};
      if (typeof exports === "object" && exports !== null)
        for (const [key, value] of Object.entries(exports)) {
          const parsed = parseExportTarget(value);
          if (parsed !== undefined) entries[key] = parsed;
        }
      packages.set(packageName, { directory, exports: entries });
    }
  }
  return packages;
}

const specifierPattern = /^(@sigo\/[^/]+)(\/.+)?$/;
const distEntry = /^\.\/dist\/(.+)\.js$/;

/**
 * Absolute source file path for `@sigo/<pkg>[/<entry>]`; resolves explicit `source` conditions first,
 * falling back to `./dist/*.js` -> `./src/*.ts` for legacy string entries, and returns undefined for
 * non-source assets (e.g. `@sigo/web/assets`, css, wasm) or missing files.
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
  if (!entry || !target) return undefined;
  if (typeof target === "object") {
    if (target.source) {
      const source = join(entry.directory, target.source);
      return existsSync(source) ? source : undefined;
    }
    const dist = target.import && distEntry.exec(target.import);
    if (!dist) return undefined;
    const source = join(entry.directory, "src", `${dist[1]}.ts`);
    return existsSync(source) ? source : undefined;
  }
  const dist = distEntry.exec(target);
  if (!dist) return undefined;
  const source = join(entry.directory, "src", `${dist[1]}.ts`);
  return existsSync(source) ? source : undefined;
}
