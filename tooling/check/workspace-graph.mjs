// Workspace package discovery and reverse dependency graph for check scripts.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

import { git } from "./git.mjs";

const DEFAULT_WORKSPACE_PATTERNS = ["apps/*", "contexts/*", "packages/*", "tooling/*"];
const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
];

const dependencyTableSchema = z.record(z.string(), z.string());
const packageManifestSchema = z.object({
  name: z.string().optional(),
  scripts: z.record(z.string(), z.string()).optional(),
  dependencies: dependencyTableSchema.optional(),
  devDependencies: dependencyTableSchema.optional(),
  peerDependencies: dependencyTableSchema.optional(),
  optionalDependencies: dependencyTableSchema.optional(),
});

function readManifest(filePath) {
  const parsed = packageManifestSchema.safeParse(JSON.parse(readFileSync(filePath, "utf8")));
  if (!parsed.success) {
    throw new Error(`Invalid package manifest at ${filePath}: ${parsed.error.message}`);
  }
  return parsed.data;
}

export function readWorkspacePatterns(cwd) {
  const file = join(cwd, "pnpm-workspace.yaml");
  if (!existsSync(file)) return DEFAULT_WORKSPACE_PATTERNS;
  const content = readFileSync(file, "utf8");
  const patterns = [];
  let inPackages = false;
  for (const rawLine of content.split("\n")) {
    const line = rawLine.replace(/#.*$/, "");
    if (/^\s*packages\s*:/.test(line)) {
      inPackages = true;
      continue;
    }
    if (inPackages) {
      const item = /^\s+-\s+['"]?([^'"\s]+)['"]?\s*$/.exec(line);
      if (item) {
        patterns.push(item[1]);
      } else if (/^\S/.test(line) && line.trim().length > 0) {
        inPackages = false;
      }
    }
  }
  return patterns.length > 0 ? patterns : DEFAULT_WORKSPACE_PATTERNS;
}

function listWorkspaceDirs(cwd, patterns) {
  const dirs = new Set();
  for (const pattern of patterns) {
    const normalized = pattern.replace(/\/+$/, "");
    if (normalized.endsWith("/*")) {
      const parent = normalized.slice(0, -2);
      const absParent = join(cwd, parent);
      if (!existsSync(absParent)) continue;
      for (const entry of readdirSync(absParent, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const relDir = `${parent}/${entry.name}`;
        if (existsSync(join(cwd, relDir, "package.json"))) dirs.add(relDir);
      }
    } else if (existsSync(join(cwd, normalized, "package.json"))) {
      dirs.add(normalized);
    }
  }
  return [...dirs].sort((a, b) => a.localeCompare(b));
}

function manifestDependencies(manifest) {
  const deps = [];
  for (const field of DEPENDENCY_FIELDS) {
    const table = manifest[field];
    if (!table || typeof table !== "object") continue;
    for (const [name, version] of Object.entries(table)) {
      if (typeof version === "string") deps.push({ name, version });
    }
  }
  return deps;
}

function loadCommitEdges(cwd, commit, patterns) {
  const dirPrefixes = new Set(
    patterns.filter((pattern) => pattern.endsWith("/*")).map((pattern) => pattern.slice(0, -2)),
  );
  const dirs = new Map();
  const depsByName = new Map();
  let files;
  try {
    files = git(cwd, ["ls-tree", "-r", "--name-only", "-z", commit])
      .split("\0")
      .filter((file) => {
        if (!file.endsWith("/package.json")) return false;
        const parts = file.split("/");
        return parts.length === 3 && dirPrefixes.has(parts[0]);
      });
  } catch {
    // Commit may be unavailable or empty; skip historical graph overlay.
    return { dirs, depsByName };
  }
  for (const file of files) {
    try {
      const parsed = packageManifestSchema.safeParse(
        JSON.parse(git(cwd, ["show", `${commit}:${file}`])),
      );
      if (!parsed.success || !parsed.data.name) continue;
      dirs.set(dirname(file), parsed.data.name);
      depsByName.set(parsed.data.name, manifestDependencies(parsed.data));
    } catch {
      // Ignore unreadable historical manifests.
    }
  }
  return { dirs, depsByName };
}

export function loadWorkspaceGraph(cwd, baseCommit = null) {
  const patterns = readWorkspacePatterns(cwd);
  const dirByName = new Map();
  const nameByDir = new Map();
  const scriptsByName = new Map();
  const rawDepsByName = new Map();

  for (const relDir of listWorkspaceDirs(cwd, patterns)) {
    const manifest = readManifest(join(cwd, relDir, "package.json"));
    if (!manifest.name) continue;
    dirByName.set(manifest.name, relDir);
    nameByDir.set(relDir, manifest.name);
    scriptsByName.set(manifest.name, manifest.scripts ?? {});
    rawDepsByName.set(manifest.name, manifestDependencies(manifest));
  }

  const consumers = new Map([...dirByName.keys()].map((name) => [name, new Set()]));
  const addEdges = (depsMap) => {
    for (const [pkgName, deps] of depsMap) {
      if (!consumers.has(pkgName)) consumers.set(pkgName, new Set());
      for (const { name: depName, version } of deps) {
        if (!version.startsWith("workspace:") && !dirByName.has(depName)) continue;
        if (!consumers.has(depName)) consumers.set(depName, new Set());
        consumers.get(depName).add(pkgName);
      }
    }
  };
  addEdges(rawDepsByName);

  const historicalNameByDir = new Map();
  if (baseCommit) {
    const historical = loadCommitEdges(cwd, baseCommit, patterns);
    for (const [relDir, pkgName] of historical.dirs) {
      historicalNameByDir.set(relDir, pkgName);
    }
    addEdges(historical.depsByName);
  }

  const rootWorkspaceDeps = new Set();
  const rootPkgPath = join(cwd, "package.json");
  const rootManifest = existsSync(rootPkgPath) ? readManifest(rootPkgPath) : null;
  const rootScripts = rootManifest?.scripts ?? {};
  if (rootManifest) {
    for (const { name: depName, version } of manifestDependencies(rootManifest)) {
      if (version.startsWith("workspace:") || dirByName.has(depName)) {
        rootWorkspaceDeps.add(depName);
      }
    }
  }

  return {
    dirByName,
    nameByDir,
    historicalNameByDir,
    scriptsByName,
    consumers,
    rootWorkspaceDeps,
    rootScripts,
  };
}

export function ownerPackageForFile(file, graph) {
  const parts = file.split("/");
  if (parts.length < 2) return null;
  const candidate = `${parts[0]}/${parts[1]}`;
  return graph.nameByDir.get(candidate) ?? graph.historicalNameByDir.get(candidate) ?? null;
}

export function resolveAffectedPackages(files, graph) {
  const direct = new Set();
  const affected = new Set();

  for (const file of files) {
    const owner = ownerPackageForFile(file, graph);
    if (!owner) continue;
    direct.add(owner);
    const queue = [owner];
    while (queue.length > 0) {
      const current = queue.pop();
      if (affected.has(current)) continue;
      affected.add(current);
      for (const consumer of graph.consumers.get(current) ?? []) {
        if (!affected.has(consumer)) queue.push(consumer);
      }
    }
  }

  const existingAffected = [...affected]
    .filter((name) => graph.dirByName.has(name))
    .sort((a, b) => a.localeCompare(b));
  return {
    direct: [...direct].sort((a, b) => a.localeCompare(b)),
    affected: existingAffected,
  };
}
