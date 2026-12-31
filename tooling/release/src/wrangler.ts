import { spawnSync } from "node:child_process";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { z } from "zod";

import { workerName } from "./cloudflare.ts";
import { MIGRATIONS_DIRECTORY, type ReleaseEnvironment, type Target } from "./plan.ts";

const ROOT = resolve(import.meta.dirname, "../../..");
const deployOutputSchema = z.object({
  type: z.literal("deploy"),
  version: z.literal(1),
  worker_name: z.string(),
  version_id: z.string().min(1),
  wrangler_environment: z.string(),
});

export function wrangler(
  directory: string,
  args: readonly string[],
  artifact?: string,
  outputFile?: string,
) {
  const config = artifact
    ? resolve(artifact, directory, "wrangler.json")
    : resolve(ROOT, directory, "wrangler.jsonc");
  const result = spawnSync("pnpm", ["exec", "wrangler", ...args, "--config", config], {
    cwd: resolve(ROOT, "tooling/release"),
    stdio: "inherit",
    ...(outputFile && { env: { ...process.env, WRANGLER_OUTPUT_FILE_PATH: outputFile } }),
  });
  if (result.status !== 0)
    throw new Error(`wrangler ${args.join(" ")} failed in ${directory} (exit ${result.status})`, {
      cause: result.error,
    });
}

const countSchema = z.tuple([
  z.object({ success: z.literal(true), results: z.tuple([z.object({ count: z.int().min(0) })]) }),
]);

/** Counts every Workspace in the environment's registry, including hidden ones. */
export function countWorkspaces(env: ReleaseEnvironment, artifact: string): number {
  const config = resolve(artifact, MIGRATIONS_DIRECTORY, "wrangler.json");
  const query = "SELECT count(*) AS count FROM workspaces";
  const args = ["d1", "execute", "DB", "--remote", "--env", env, "--json", "--command", query];
  const result = spawnSync("pnpm", ["exec", "wrangler", ...args, "--config", config], {
    cwd: resolve(ROOT, "tooling/release"),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
  if (result.status !== 0)
    throw new Error(`Counting ${env} Workspaces failed (exit ${result.status})`, {
      cause: result.error,
    });
  return countSchema.parse(JSON.parse(result.stdout))[0].results[0].count;
}

export function deployWorker(
  target: Target,
  env: ReleaseEnvironment,
  sha: string,
  release: string,
  artifact: string,
): string {
  using temporary = mkdtempDisposableSync(resolve(tmpdir(), "sigo-wrangler-"));
  const outputFile = resolve(temporary.path, "deploy.ndjson");
  writeFileSync(outputFile, "");
  const name = workerName(target.name, env);
  const output = resolve(artifact, target.directory, "dist");
  const entry = target.runtimeVars ? [resolve(output, "index.js")] : ["--assets", output];
  const vars = target.runtimeVars
    ? ["--var", `SIGO_RELEASE_SHA:${sha}`, "--var", `SIGO_RELEASE:${release}`]
    : [];
  wrangler(
    target.directory,
    ["deploy", ...entry, "--no-bundle", "--no-autoconfig", "--env", env, "--name", name, ...vars],
    artifact,
    outputFile,
  );
  const deployments = readFileSync(outputFile, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => deployOutputSchema.safeParse(JSON.parse(line)))
    .flatMap((result) => (result.success ? [result.data] : []));
  const [deployment] = deployments;
  if (
    deployments.length !== 1 ||
    deployment?.worker_name !== name ||
    deployment.wrangler_environment !== env
  ) {
    throw new Error(
      `Wrangler did not report an unambiguous deployment version for ${name} in ${env}`,
    );
  }
  return deployment.version_id;
}
