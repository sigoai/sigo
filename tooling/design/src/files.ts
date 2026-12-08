import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/** Recursively lists files under `dir` (relative to the repo root) that `accept` allows, returning repo-relative paths; skips node_modules and hidden directories. */
export function listFiles(root: string, dir: string, accept: (name: string) => boolean): string[] {
  if (!existsSync(join(root, dir))) return [];
  return readdirSync(join(root, dir)).flatMap((name) => {
    if (name === "node_modules" || name.startsWith(".")) return [];
    const path = join(dir, name);
    if (statSync(join(root, path)).isDirectory()) return listFiles(root, path, accept);
    return accept(name) ? [path] : [];
  });
}

/** Files under each app's `src` that `accept` allows (repo-relative paths). */
export function listAppFiles(root: string, accept: (name: string) => boolean): string[] {
  if (!existsSync(join(root, "apps"))) return [];
  return readdirSync(join(root, "apps"), { withFileTypes: true })
    .filter((dirent) => dirent.isDirectory())
    .flatMap((dirent) => listFiles(root, join("apps", dirent.name, "src"), accept));
}
