// Official Service release (ADR-0040), run by `.github/workflows/release.yml` from a built workspace:
//
//   node tooling/release/src/cli.ts deploy --env <staging|production> --sha <40-char sha> --release <id>
//   node tooling/release/src/cli.ts rollback --env <staging|production>
//
// deploy: records each Worker's active version, applies additive D1 migrations, deploys Relay -> API -> Web with
// `wrangler deploy --env <env>`, and waits until each target's version probe reports the released sha. Any failure
// rolls the already-deployed Workers back to their recorded versions in reverse order and exits non-zero. D1
// migrations are forward-only and are never rolled back, so every migration must stay compatible with the previous
// release (split destructive changes across two releases).
//
// rollback: moves every Worker back to its previous version (`wrangler rollback`), in reverse deploy order. Rolling
// forward is a normal release of a fixed commit.
import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import {
  MIGRATIONS_DIRECTORY,
  ORIGINS,
  readActiveVersion,
  releaseEnvironmentSchema,
  reportsSha,
  shaSchema,
  TARGETS,
  type ReleaseEnvironment,
  type Target,
} from "./plan.ts";

const ROOT = resolve(import.meta.dirname, "../../..");
const PROBE_TIMEOUT_MS = 180_000;
const PROBE_INTERVAL_MS = 5_000;

function wrangler(directory: string, args: readonly string[], capture = false): string {
  const result = spawnSync("pnpm", ["exec", "wrangler", ...args], {
    cwd: resolve(ROOT, directory),
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
  });
  if (result.status !== 0)
    throw new Error(`wrangler ${args.join(" ")} failed in ${directory} (exit ${result.status})`);
  return result.stdout ?? "";
}

function activeVersion(target: Target, env: ReleaseEnvironment): string | undefined {
  try {
    return readActiveVersion(
      wrangler(target.directory, ["deployments", "status", "--json", "--env", env], true),
    );
  } catch {
    // First release of this Worker: there is no deployment to read or restore.
    return undefined;
  }
}

function summary(line: string) {
  console.log(line);
  const file = process.env["GITHUB_STEP_SUMMARY"];
  if (file) appendFileSync(file, `${line}\n`);
}

async function waitForSha(url: string, sha: string) {
  const deadline = Date.now() + PROBE_TIMEOUT_MS;
  let last = "no response";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { headers: { "Cache-Control": "no-cache" } });
      const body: unknown = response.ok ? await response.json() : undefined;
      if (reportsSha(body, sha)) return;
      last = `HTTP ${response.status}`;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await new Promise((done) => setTimeout(done, PROBE_INTERVAL_MS));
  }
  throw new Error(
    `${url} did not report ${sha} within ${PROBE_TIMEOUT_MS / 1000}s (last: ${last})`,
  );
}

async function deploy(env: ReleaseEnvironment, sha: string, release: string) {
  const origins = ORIGINS[env];
  const previous = new Map(TARGETS.map((target) => [target.name, activeVersion(target, env)]));
  summary(`## Release ${release} of ${sha} to ${env}`);
  for (const [name, version] of previous) summary(`- ${name} before: ${version ?? "none"}`);

  wrangler(MIGRATIONS_DIRECTORY, ["d1", "migrations", "apply", "DB", "--remote", "--env", env]);
  summary("- D1 migrations applied");

  const deployed: Target[] = [];
  try {
    for (const target of TARGETS) {
      const vars = target.runtimeVars
        ? ["--var", `SIGO_RELEASE_SHA:${sha}`, "--var", `SIGO_RELEASE:${release}`]
        : [];
      wrangler(target.directory, ["deploy", "--env", env, ...vars]);
      deployed.push(target);
      await waitForSha(target.probe(origins), sha);
      summary(`- ${target.name} live at ${target.probe(origins)}`);
    }
  } catch (error) {
    summary(`- FAILED: ${error instanceof Error ? error.message : String(error)}`);
    for (const target of deployed.toReversed()) {
      const version = previous.get(target.name);
      if (!version) {
        summary(`- ${target.name}: no previous version to restore; left on the new version`);
        continue;
      }
      wrangler(target.directory, [
        "rollback",
        version,
        "--env",
        env,
        "--yes",
        "--message",
        `Automatic rollback of release ${release}`,
      ]);
      summary(`- ${target.name} rolled back to ${version}`);
    }
    process.exitCode = 1;
  }
}

function rollback(env: ReleaseEnvironment) {
  for (const target of TARGETS.toReversed()) {
    wrangler(target.directory, ["rollback", "--env", env, "--yes", "--message", "Manual rollback"]);
    summary(`- ${target.name} rolled back to its previous version in ${env}`);
  }
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      env: { type: "string" },
      sha: { type: "string" },
      release: { type: "string" },
    },
  });
  const env = releaseEnvironmentSchema.parse(values.env);
  switch (positionals[0]) {
    case "deploy":
      await deploy(env, shaSchema.parse(values.sha), values.release ?? "local");
      return;
    case "rollback":
      rollback(env);
      return;
    default:
      throw new Error(
        "usage: cli.ts <deploy|rollback> --env <staging|production> [--sha <sha> --release <id>]",
      );
  }
}

await main();
