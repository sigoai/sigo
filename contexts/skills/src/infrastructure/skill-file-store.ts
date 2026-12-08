import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

import {
  formatSkillMarkdown,
  isSafeRelativeReferencePath,
  MAX_SKILL_FILE_BYTES,
  MAX_SKILL_REFERENCE_FILES,
  normalizeSkillSlug,
  parseSkillMarkdown,
  type SkillBundle,
  type SkillReferenceFile,
} from "../contract.ts";

/** Discovered read-only workspace skill loaded from `<workspaceRoot>/.agents/skills/<slug>/SKILL.md`. */
export interface WorkspaceSkillRecord {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly skillMarkdown: string;
  readonly references: readonly SkillReferenceFile[];
  readonly workspacePath: string;
  readonly updatedAt: number;
}

/** Materialized skill entry written into a `herdr-core` `Run` mount directory. */
export interface MountedRunSkill {
  readonly slug: string;
  readonly name: string;
  readonly sourceKind: string;
  readonly tainted: boolean;
  readonly skillPath: string;
  readonly referenceCount: number;
}

/** Result of mounting a Bot's enabled skills into an isolated Run mount directory. */
export interface RunSkillMountResult {
  readonly mountDir: string;
  readonly catalogPath: string;
  readonly mountedSkills: readonly MountedRunSkill[];
}

export interface SkillFileStore {
  readonly skillsRoot: string;
  readonly runMountsRoot: string;
  skillDirectory(slug: string): string;
  syncActiveSkill(input: {
    readonly slug: string;
    readonly skillMarkdown: string;
    readonly references: readonly SkillReferenceFile[];
  }): string;
  removeSyncedSkill(slug: string): void;
  importDirectory(dirPath: string): SkillBundle;
  exportDirectory(bundle: SkillBundle, targetDir: string): string;
  discoverWorkspaceSkills(workspaceRoot: string): WorkspaceSkillRecord[];
  mountSkillsForRun(input: {
    readonly runId: string;
    readonly skills: readonly {
      readonly slug: string;
      readonly name: string;
      readonly description: string;
      readonly sourceKind: string;
      readonly tainted: boolean;
      readonly skillMarkdown: string;
      readonly references: readonly SkillReferenceFile[];
    }[];
  }): RunSkillMountResult;
  cleanupRunMount(runId: string): void;
}

function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    // Non-POSIX filesystems may ignore chmod.
  }
}

function writePrivateTextFile(filePath: string, content: string): void {
  ensurePrivateDir(dirname(filePath));
  writeFileSync(filePath, content, { encoding: "utf8", mode: 0o600 });
  try {
    chmodSync(filePath, 0o600);
  } catch {
    // Non-POSIX filesystems may ignore chmod.
  }
}

function sha256Text(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

function assertSafeSlug(slug: string): string {
  if (!/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(slug)) {
    throw new Error(`Invalid skill slug: "${slug}".`);
  }
  return slug;
}

function assertSafeRunId(runId: string): string {
  const safe = runId.replaceAll(/[^a-zA-Z0-9._-]/g, "_").slice(0, 96);
  if (!safe || safe === "." || safe === "..") {
    throw new Error(`Invalid runId for skill mount: "${runId}".`);
  }
  return safe;
}

/**
 * Walk a skill directory read-only, collecting whitelisted relative text reference files
 * while refusing symlinks or paths that escape the root directory.
 */
function readWhitelistedReferences(rootDir: string): SkillReferenceFile[] {
  const realRoot = realpathSync(rootDir);
  const refs: SkillReferenceFile[] = [];

  function walk(currentDir: string): void {
    const entries = readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (refs.length >= MAX_SKILL_REFERENCE_FILES) return;
      if (entry.name.startsWith(".")) continue;
      const fullPath = join(currentDir, entry.name);
      const lstat = lstatSync(fullPath);
      if (lstat.isSymbolicLink()) continue;

      const relPath = relative(rootDir, fullPath).split(sep).join("/");
      if (lstat.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (!lstat.isFile()) continue;
      if (relPath.toLowerCase() === "skill.md") continue;
      if (!isSafeRelativeReferencePath(relPath)) continue;
      if (lstat.size > MAX_SKILL_FILE_BYTES) continue;

      const realFile = realpathSync(fullPath);
      if (realFile !== realRoot && !realFile.startsWith(`${realRoot}${sep}`)) continue;

      const buffer = readFileSync(fullPath);
      // Reject binary files containing NUL bytes.
      if (buffer.includes(0)) continue;
      const content = buffer.toString("utf8");
      refs.push({
        path: relPath,
        content,
        sha256: sha256Text(content),
      });
    }
  }

  walk(rootDir);
  refs.sort((a, b) => a.path.localeCompare(b.path));
  return refs;
}

function readSkillDirectory(dirPath: string): {
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly skillMarkdown: string;
  readonly references: SkillReferenceFile[];
  readonly updatedAt: number;
} {
  const resolved = resolve(dirPath);
  if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
    throw new Error(`Skill directory does not exist: ${dirPath}`);
  }
  const skillMdPath = join(resolved, "SKILL.md");
  if (!existsSync(skillMdPath)) {
    throw new Error(`Missing SKILL.md inside ${dirPath}`);
  }
  const lstat = lstatSync(skillMdPath);
  if (lstat.isSymbolicLink() || !lstat.isFile()) {
    throw new Error(`SKILL.md must be a regular file inside ${dirPath}`);
  }
  if (lstat.size > MAX_SKILL_FILE_BYTES) {
    throw new Error(`SKILL.md exceeds ${MAX_SKILL_FILE_BYTES} bytes limit.`);
  }
  const rawBuffer = readFileSync(skillMdPath);
  if (rawBuffer.includes(0)) {
    throw new Error(`SKILL.md must be valid UTF-8 text.`);
  }
  const rawMarkdown = rawBuffer.toString("utf8");
  const parsed = parseSkillMarkdown(rawMarkdown);
  const folderName = basename(resolved) || "imported-skill";
  const slug =
    normalizeSkillSlug(folderName) || normalizeSkillSlug(parsed.name ?? "imported-skill");
  const name = parsed.name?.trim() || folderName;
  const description =
    parsed.description?.trim() ||
    parsed.body
      .split(/\r?\n/)
      .map((line) => line.replace(/^#+\s*/, "").trim())
      .find((line) => line.length > 0)
      ?.slice(0, 240) ||
    `Imported skill ${name}`;

  const skillMarkdown = rawMarkdown.startsWith("---\n")
    ? rawMarkdown
    : formatSkillMarkdown({ name, description, body: rawMarkdown });

  const references = readWhitelistedReferences(resolved);
  return {
    slug: assertSafeSlug(slug),
    name,
    description,
    skillMarkdown,
    references,
    updatedAt: Math.trunc(lstat.mtimeMs),
  };
}

function importSkillDirectory(dirPath: string): SkillBundle {
  const loaded = readSkillDirectory(dirPath);
  return {
    formatVersion: 1,
    slug: loaded.slug,
    name: loaded.name,
    description: loaded.description,
    skillMarkdown: loaded.skillMarkdown,
    references: loaded.references,
    sourceKind: "imported",
    tainted: true,
  };
}

function exportSkillDirectory(bundle: SkillBundle, targetDir: string): string {
  const safeSlug = assertSafeSlug(bundle.slug);
  const destDir = join(resolve(targetDir), safeSlug);
  mkdirSync(destDir, { recursive: true });
  writeFileSync(join(destDir, "SKILL.md"), bundle.skillMarkdown, "utf8");
  for (const ref of bundle.references) {
    if (!isSafeRelativeReferencePath(ref.path)) {
      throw new Error(`Unsafe skill reference path: "${ref.path}".`);
    }
    const refPath = join(destDir, ...ref.path.split("/"));
    mkdirSync(dirname(refPath), { recursive: true });
    writeFileSync(refPath, ref.content, "utf8");
  }
  return destDir;
}

function discoverWorkspaceSkillRecords(workspaceRoot: string): WorkspaceSkillRecord[] {
  const resolvedRoot = resolve(workspaceRoot);
  const agentsSkillsDir = join(resolvedRoot, ".agents", "skills");
  if (!existsSync(agentsSkillsDir)) return [];
  let dirStat: ReturnType<typeof statSync>;
  try {
    dirStat = statSync(agentsSkillsDir);
  } catch {
    return [];
  }
  if (!dirStat.isDirectory()) return [];

  const results: WorkspaceSkillRecord[] = [];
  const entries = readdirSync(agentsSkillsDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    if (!entry.isDirectory()) continue;
    const candidateDir = join(agentsSkillsDir, entry.name);
    if (!existsSync(join(candidateDir, "SKILL.md"))) continue;
    try {
      const loaded = readSkillDirectory(candidateDir);
      results.push({
        id: `workspace:${loaded.slug}`,
        slug: loaded.slug,
        name: loaded.name,
        description: loaded.description,
        skillMarkdown: loaded.skillMarkdown,
        references: loaded.references,
        workspacePath: candidateDir,
        updatedAt: loaded.updatedAt,
      });
    } catch {
      // Skip malformed workspace skills rather than failing discovery for valid siblings.
    }
  }
  results.sort((a, b) => a.slug.localeCompare(b.slug));
  return results;
}

/**
 * On-disk storage for standard `<env>/skills/<name>/SKILL.md` directories,
 * read-only workspace `.agents/skills` discovery, standard directory import/export,
 * and `herdr-core` `Run` skill mounts.
 */
export function createSkillFileStore(skillsRoot: string, runMountsRoot?: string): SkillFileStore {
  const resolvedSkillsRoot = resolve(skillsRoot);
  const resolvedMountsRoot = resolve(
    runMountsRoot ?? join(dirname(resolvedSkillsRoot), "skills-mounts"),
  );

  function skillDirectory(slug: string): string {
    return join(resolvedSkillsRoot, assertSafeSlug(slug));
  }

  function syncActiveSkill(input: {
    readonly slug: string;
    readonly skillMarkdown: string;
    readonly references: readonly SkillReferenceFile[];
  }): string {
    const dir = skillDirectory(input.slug);
    ensurePrivateDir(resolvedSkillsRoot);
    // Clean stale files inside this skill's directory before writing active version + references.
    rmSync(dir, { recursive: true, force: true });
    ensurePrivateDir(dir);
    writePrivateTextFile(join(dir, "SKILL.md"), input.skillMarkdown);
    for (const ref of input.references) {
      if (!isSafeRelativeReferencePath(ref.path)) {
        throw new Error(`Unsafe skill reference path: "${ref.path}".`);
      }
      writePrivateTextFile(join(dir, ...ref.path.split("/")), ref.content);
    }
    return dir;
  }

  function removeSyncedSkill(slug: string): void {
    const dir = skillDirectory(slug);
    rmSync(dir, { recursive: true, force: true });
  }

  function mountSkillsForRun(input: {
    readonly runId: string;
    readonly skills: readonly {
      readonly slug: string;
      readonly name: string;
      readonly description: string;
      readonly sourceKind: string;
      readonly tainted: boolean;
      readonly skillMarkdown: string;
      readonly references: readonly SkillReferenceFile[];
    }[];
  }): RunSkillMountResult {
    const safeRunId = assertSafeRunId(input.runId);
    const mountDir = join(resolvedMountsRoot, safeRunId);
    rmSync(mountDir, { recursive: true, force: true });
    ensurePrivateDir(mountDir);

    const mountedSkills: MountedRunSkill[] = [];
    const catalogLines: string[] = ["# Mounted Skills", ""];

    for (const skill of input.skills) {
      const safeSlug = assertSafeSlug(skill.slug);
      const skillDir = join(mountDir, safeSlug);
      ensurePrivateDir(skillDir);
      const skillPath = join(skillDir, "SKILL.md");
      writePrivateTextFile(skillPath, skill.skillMarkdown);
      for (const ref of skill.references) {
        if (!isSafeRelativeReferencePath(ref.path)) continue;
        writePrivateTextFile(join(skillDir, ...ref.path.split("/")), ref.content);
      }
      mountedSkills.push({
        slug: safeSlug,
        name: skill.name,
        sourceKind: skill.sourceKind,
        tainted: skill.tainted,
        skillPath,
        referenceCount: skill.references.length,
      });
      const trustTag = skill.tainted ? " [untrusted]" : "";
      catalogLines.push(`- \`/${safeSlug}\` (${skill.name}${trustTag}): ${skill.description}`);
    }

    const catalogPath = join(mountDir, "CATALOG.md");
    writePrivateTextFile(catalogPath, `${catalogLines.join("\n")}\n`);

    return {
      mountDir,
      catalogPath,
      mountedSkills,
    };
  }

  function cleanupRunMount(runId: string): void {
    const safeRunId = assertSafeRunId(runId);
    rmSync(join(resolvedMountsRoot, safeRunId), { recursive: true, force: true });
  }

  return {
    skillsRoot: resolvedSkillsRoot,
    runMountsRoot: resolvedMountsRoot,
    skillDirectory,
    syncActiveSkill,
    removeSyncedSkill,
    importDirectory: importSkillDirectory,
    exportDirectory: exportSkillDirectory,
    discoverWorkspaceSkills: discoverWorkspaceSkillRecords,
    mountSkillsForRun,
    cleanupRunMount,
  };
}
