// Whether the build output that tests run against was built from the sources in this checkout. Each build records its
// sources, because modification times cannot tell: Git checkouts and cache restores change them.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { z } from "zod";

const run = promisify(execFile);
export const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

const BUILD_PACKAGES = {
  web: ["@sigo/web"],
  workers: ["@sigo/server", "@sigo/relay-worker"],
} as const;

const buildFilters = Object.values(BUILD_PACKAGES)
  .flat()
  .map((name) => `--filter=${name}`);

/** Builds the Web app and the Workers that specs and `pnpm dev:workspace --isolated` run. */
export const BUILD_COMMAND = `VITE_SIGO_TEST_HOOKS=1 pnpm exec turbo run build ${buildFilters.join(" ")}`;
export const CLI_BUILD_COMMAND = "pnpm build:cli";

export type ArtifactName = "web" | "workers" | "sigo";

export interface ArtifactStatus {
  readonly current: boolean;
  readonly detail: string;
  /** The command that brings the artifact up to date; null when it is current. */
  readonly remedy: string | null;
}

interface InspectOptions {
  readonly root?: string;
  readonly signal?: AbortSignal | undefined;
}

const dryRunSchema = z.object({
  tasks: z.array(z.object({ taskId: z.string(), hash: z.string(), directory: z.string() })),
});

const readText = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : undefined);

/** Compares the Turbo hash that each `build` script records with the hash of the current sources. */
async function inspectBuild(
  name: keyof typeof BUILD_PACKAGES,
  { root = REPO_ROOT, signal }: InspectOptions,
): Promise<ArtifactStatus> {
  const env: NodeJS.ProcessEnv = { ...process.env, VITE_SIGO_TEST_HOOKS: "1" };
  // Vitest sets it, and Turbo hashes it.
  if (env.NODE_ENV === "test") delete env.NODE_ENV;
  const { stdout } = await run(
    join(root, "node_modules/.bin/turbo"),
    ["run", "build", "--dry=json", ...buildFilters],
    { cwd: root, env, maxBuffer: MAX_OUTPUT_BYTES, signal },
  );
  const { tasks } = dryRunSchema.parse(JSON.parse(stdout));
  const outputs: string[] = [];
  for (const item of BUILD_PACKAGES[name]) {
    const task = tasks.find(({ taskId }) => taskId === `${item}#build`);
    if (!task) throw new Error(`Turbo does not list ${item}#build`);
    const output = `${task.directory}/dist`;
    const stale = (detail: string) => ({ current: false, detail, remedy: BUILD_COMMAND });
    if (!existsSync(join(root, output))) return stale(`${output} is missing`);
    if (readText(join(root, task.directory, ".turbo/build-hash")) !== task.hash)
      return stale(`${output} was not built from the current sources`);
    outputs.push(output);
  }
  return { current: true, detail: `${outputs.join(", ")} built from this checkout`, remedy: null };
}

const SIGO = "target/release/sigo";
/** Lies beside the binary; whoever copies the binary to another worktree copies this too. */
const SIGO_SOURCES = `${SIGO}.sources.json`;

const sigoSourcesSchema = z.object({
  /** Hash of the binary that `files` describes. */
  binary: z.string(),
  /** Hash of each source file, by its path in the repository. */
  files: z.record(z.string(), z.string()),
});

const hashFile = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

const SIGO_INPUTS = [
  "crates",
  // Tests of a crate do not go into the binary.
  ":(exclude,glob)crates/*/tests/**",
  "proto",
  ".cargo",
  "Cargo.toml",
  "Cargo.lock",
  "rust-toolchain.toml",
  "herdr.lock.toml",
  "contexts/model-access/src/listed-models.json",
];

/** Hashes of the files that `sigo` is built from. */
export async function hashSigoSources(root = REPO_ROOT): Promise<Record<string, string>> {
  const { stdout } = await run(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...SIGO_INPUTS],
    { cwd: root, maxBuffer: MAX_OUTPUT_BYTES },
  );
  const paths = stdout.split("\0").filter((path) => path && existsSync(join(root, path)));
  return Object.fromEntries(paths.map((path) => [path, hashFile(join(root, path))]));
}

/** Records that the binary was just built from `files`. */
export function recordSigoSources(files: Record<string, string>, root = REPO_ROOT) {
  const binary = hashFile(join(root, SIGO));
  writeFileSync(join(root, SIGO_SOURCES), JSON.stringify({ binary, files }));
}

const staleSigo = (detail: string): ArtifactStatus => ({
  current: false,
  detail,
  remedy: CLI_BUILD_COMMAND,
});

async function inspectSigo({ root = REPO_ROOT }: InspectOptions): Promise<ArtifactStatus> {
  if (!existsSync(join(root, SIGO))) return staleSigo(`${SIGO} is missing`);
  const record = readText(join(root, SIGO_SOURCES));
  const sources = record && sigoSourcesSchema.parse(JSON.parse(record));
  if (!sources || sources.binary !== hashFile(join(root, SIGO)))
    return staleSigo(`${SIGO} has no record of its sources`);
  const files = await hashSigoSources(root);
  const changed = [...new Set([...Object.keys(files), ...Object.keys(sources.files)])].filter(
    (path) => files[path] !== sources.files[path],
  );
  if (changed.length > 0) {
    const more = changed.length > 1 ? ` and ${String(changed.length - 1)} more` : "";
    return staleSigo(`${SIGO} was built before ${changed[0] ?? ""}${more} changed`);
  }
  return { current: true, detail: `${SIGO} built from this checkout`, remedy: null };
}

export function inspectArtifact(
  name: ArtifactName,
  options: InspectOptions = {},
): Promise<ArtifactStatus> {
  return name === "sigo" ? inspectSigo(options) : inspectBuild(name, options);
}

/** Throws when an artifact in `names` was built from other sources, with the command that rebuilds it. */
export async function requireCurrentArtifacts(names: Iterable<ArtifactName>) {
  const statuses = await Promise.all([...names].map((name) => inspectArtifact(name)));
  const stale = statuses.filter(({ current }) => !current);
  if (stale.length === 0) return;
  throw new Error(
    [
      "The build does not match this checkout:",
      ...stale.map(({ detail }) => `  ${detail}`),
      "Rebuild, then try again:",
      ...new Set(stale.map(({ remedy }) => `  ${remedy ?? ""}`)),
    ].join("\n"),
  );
}
