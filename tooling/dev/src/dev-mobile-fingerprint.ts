import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { z } from "zod";

import { computeNativeFingerprint } from "./dev-mobile-config.ts";

const IGNORED_MODULE_DIRS = new Set(["build", ".build", "node_modules", ".git"]);

const mobilePackageSchema = z.object({
  dependencies: z.record(z.string(), z.string()).optional(),
});

function walkFiles(dir: string, root: string, entries: { path: string; content: string }[]): void {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (IGNORED_MODULE_DIRS.has(name) || name === ".DS_Store") continue;
    const full = join(dir, name);
    const stats = statSync(full);
    if (stats.isDirectory()) {
      walkFiles(full, root, entries);
    } else if (stats.isFile()) {
      entries.push({ path: relative(root, full), content: readFileSync(full, "utf8") });
    }
  }
}

/** Fingerprint the tracked sources that shape the generated native projects. */
export function collectNativeFingerprint(mobileDir: string): string {
  const entries: { path: string; content: string }[] = [];
  const pkgPath = join(mobileDir, "package.json");
  const pkg = mobilePackageSchema.safeParse(JSON.parse(readFileSync(pkgPath, "utf8")));
  const deps = pkg.success && pkg.data.dependencies ? pkg.data.dependencies : {};
  const sortedDeps = Object.keys(deps)
    .sort()
    .map((key) => `${key}:${deps[key] ?? ""}`)
    .join("\n");
  entries.push({ path: "package.json#dependencies", content: sortedDeps });

  for (const rel of ["app.json", "ios/Podfile"]) {
    const full = join(mobileDir, rel);
    if (existsSync(full)) entries.push({ path: rel, content: readFileSync(full, "utf8") });
  }
  for (const dir of ["modules", "plugins"]) walkFiles(join(mobileDir, dir), mobileDir, entries);
  return computeNativeFingerprint(entries);
}
