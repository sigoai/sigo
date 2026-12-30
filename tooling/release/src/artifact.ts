import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  createReadStream,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import JSON5 from "json5";
import { z } from "zod";

import { MIGRATIONS_DIRECTORY, shaSchema, TARGETS } from "./plan.ts";

const MODE = "official-service";
const MANIFEST = "release.json";
export const digestSchema = z.string().regex(/^[0-9a-f]{64}$/u, "expected a SHA-256 digest");
export const githubIdSchema = z.string().regex(/^[1-9][0-9]*$/u, "expected a positive GitHub ID");

const originSchema = z.strictObject({
  repository: z.literal("sigoai/sigo"),
  ref: z.literal("refs/heads/main"),
  workflowRef: z.enum([
    "sigoai/sigo/.github/workflows/ci.yml@refs/heads/main",
    "sigoai/sigo/.github/workflows/release.yml@refs/heads/main",
  ]),
  workflowSha: shaSchema,
  run: githubIdSchema,
  attempt: githubIdSchema,
});

const manifestSchema = z.strictObject({
  schema: z.literal(1),
  mode: z.literal(MODE),
  sha: shaSchema,
  origin: originSchema,
  webOnly: z.boolean().optional(),
});

function githubOrigin(attempt: string | undefined) {
  return originSchema.parse({
    repository: process.env["GITHUB_REPOSITORY"],
    ref: process.env["GITHUB_REF"],
    workflowRef: process.env["GITHUB_WORKFLOW_REF"],
    workflowSha: process.env["GITHUB_WORKFLOW_SHA"],
    run: process.env["GITHUB_RUN_ID"],
    attempt,
  });
}

function tar(args: readonly string[]): string {
  const result = spawnSync("tar", args, {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, LC_ALL: "C", TAR_OPTIONS: "" },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Could not process release archive: ${result.stderr}`);
  return result.stdout;
}

async function digest(archive: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(archive)) hash.update(chunk);
  return hash.digest("hex");
}

function json(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

// Candidate configs are consumed by a privileged Wrangler process. Allow only the
// fields used by the Official Service and restrict every file input to the archive.
const wranglerEnvironmentSchema = z.strictObject({
  name: z.string().optional(),
  send_metrics: z.boolean().optional(),
  main: z.enum(["src/index.ts", "dist/index.js"]).optional(),
  compatibility_date: z.iso.date().optional(),
  compatibility_flags: z.array(z.string()).optional(),
  workers_dev: z.boolean().optional(),
  preview_urls: z.boolean().optional(),
  routes: z.array(z.strictObject({ pattern: z.string(), custom_domain: z.boolean() })).optional(),
  vars: z.record(z.string(), z.string()).optional(),
  assets: z
    .strictObject({
      directory: z.literal("./dist"),
      not_found_handling: z.literal("single-page-application").optional(),
    })
    .optional(),
  d1_databases: z
    .array(
      z.strictObject({
        binding: z.string(),
        database_name: z.string(),
        migrations_dir: z.literal("migrations").optional(),
      }),
    )
    .optional(),
  browser: z.strictObject({ binding: z.literal("EXPLAINER_BROWSER") }).optional(),
  r2_buckets: z.array(z.strictObject({ binding: z.string(), bucket_name: z.string() })).optional(),
  // Cloudflare Email Service binding without address restrictions (ADR-0052).
  send_email: z.array(z.strictObject({ name: z.string() })).optional(),
  ratelimits: z
    .array(
      z.strictObject({
        name: z.string(),
        namespace_id: z.string().regex(/^\d+$/),
        simple: z.strictObject({
          limit: z.number().int().positive(),
          period: z.union([z.literal(10), z.literal(60)]),
        }),
      }),
    )
    .optional(),
  triggers: z.strictObject({ crons: z.array(z.string()) }).optional(),
  durable_objects: z
    .strictObject({
      bindings: z.array(z.strictObject({ name: z.string(), class_name: z.string() })),
    })
    .optional(),
  migrations: z
    .array(
      z.strictObject({
        tag: z.string(),
        new_sqlite_classes: z.array(z.string()).optional(),
        deleted_classes: z.array(z.string()).optional(),
      }),
    )
    .optional(),
  services: z
    .array(
      z.union([
        z.strictObject({ binding: z.string(), service: z.string(), entrypoint: z.string() }),
        z.strictObject({
          binding: z.literal("WORKSPACE_BACKUPS"),
          service: z.enum(["sigo-workspace-backups", "sigo-workspace-backups-staging"]),
        }),
        z.strictObject({
          binding: z.literal("WORKSPACE_FILE_ARCHIVE"),
          service: z.enum(["sigo-workspace-files", "sigo-workspace-files-staging"]),
        }),
      ]),
    )
    .optional(),
});

const wranglerConfigSchema = wranglerEnvironmentSchema.extend({
  env: z.strictObject({
    staging: wranglerEnvironmentSchema,
    production: wranglerEnvironmentSchema,
  }),
});

function validateConfig(input: unknown, target: (typeof TARGETS)[number]) {
  const config = wranglerConfigSchema.parse(input);
  for (const env of ["staging", "production"] as const) {
    const backup = config.env[env].services?.filter((s) => s.binding === "WORKSPACE_BACKUPS") ?? [];
    const worker = env === "staging" ? "sigo-workspace-backups-staging" : "sigo-workspace-backups";
    if (
      target.name === "server"
        ? backup.length !== 1 || backup[0]?.service !== worker || "entrypoint" in backup[0]
        : backup.length > 0
    )
      throw new Error("Invalid Workspace backup binding");
    const archive =
      config.env[env].services?.filter((service) => service.binding === "WORKSPACE_FILE_ARCHIVE") ??
      [];
    const expected = env === "staging" ? "sigo-workspace-files-staging" : "sigo-workspace-files";
    if (
      target.name === "server"
        ? archive.length !== 1 || archive[0]?.service !== expected || "entrypoint" in archive[0]
        : archive.length > 0
    )
      throw new Error("Invalid Workspace file archive binding");
  }
  if (
    config.browser ||
    (target.name !== "server" && (config.env.staging.browser || config.env.production.browser))
  ) {
    throw new Error("Browser Run is supported only for Official Service API environments");
  }
  if (
    target.name === "server" &&
    [config.env.staging, config.env.production].some(
      (settings) => settings.vars?.["SIGO_WORKSPACE_ISOLATION"] !== "1",
    )
  )
    throw new Error("API artifact lacks Workspace isolation support");
  for (const settings of [config, config.env.staging, config.env.production]) {
    if (target.runtimeVars && settings.assets)
      throw new Error("Unexpected Worker assets configuration");
    if (!target.runtimeVars && settings.main)
      throw new Error("The Web release must be assets-only");
  }
  return config;
}

function checkLayout(directory: string, sha: string, webOnly: boolean) {
  const web = z.object({ service: z.literal("sigo-web"), sha: shaSchema, mode: z.literal(MODE) });
  const version = web.safeParse(json(join(directory, "apps/web/dist/version.json")));
  if (!version.success || version.data.sha !== sha) {
    throw new Error("Web build does not report the candidate SHA and official-service mode");
  }
  readFileSync(join(directory, "apps/web/dist/index.html"));
  if (
    !webOnly &&
    !readdirSync(join(directory, MIGRATIONS_DIRECTORY, "migrations")).some((file) =>
      file.endsWith(".sql"),
    )
  ) {
    throw new Error("Release archive has no D1 migrations");
  }
  if (webOnly && readdirSync(join(directory, "apps")).some((name) => name !== "web"))
    throw new Error("Web-only archive contains a Service target");
  for (const target of TARGETS) {
    if (webOnly && target.unit !== "web") continue;
    const app = join(directory, target.directory);
    const config = validateConfig(json(join(app, "wrangler.json")), target);
    if (target.runtimeVars) {
      if (
        config.main !== "dist/index.js" ||
        config.env.staging.main ||
        config.env.production.main
      ) {
        throw new Error(`Invalid release entrypoint for ${target.name}`);
      }
      readFileSync(join(app, "dist/index.js"));
    }
  }
}

// Only the manifest, deployment configs, compiled outputs, and D1 SQL are present. Check both names
// and entry types before extraction so tar cannot link or write outside of the fresh directory.
const allowedPath =
  /^(?:release\.json|apps(?:\/(?:web|relay|server)(?:\/(?:wrangler\.json|dist(?:\/[A-Za-z0-9_@.+-]+)*))?)?|apps\/server\/migrations(?:\/[A-Za-z0-9_.-]+\.sql)?)$/u;

function checkTar(archive: string) {
  const paths = tar(["-tzf", archive]).trimEnd().split("\n");
  const entries = new Set<string>();
  for (const path of paths) {
    const name = path.replace(/\/$/u, "");
    if (
      !allowedPath.test(name) ||
      name.split("/").some((part) => part === "." || part === "..") ||
      entries.has(name)
    ) {
      throw new Error(`Unexpected release archive entry: ${name}`);
    }
    entries.add(name);
  }
  const details = tar(["-tvzf", archive]).trimEnd().split("\n");
  if (details.length !== entries.size || details.some((line) => !/^[d-]/u.test(line))) {
    throw new Error("Release archive contains a link or special file");
  }
}

export async function packArtifact(
  workspace: string,
  archive: string,
  sha: string,
  webOnly = false,
) {
  const origin = githubOrigin(process.env["GITHUB_RUN_ATTEMPT"]);
  const directory = mkdtempSync(join(tmpdir(), "sigo-release-pack-"));
  try {
    for (const target of TARGETS) {
      if (webOnly && target.unit !== "web") continue;
      const source = join(workspace, target.directory);
      const destination = join(directory, target.directory);
      mkdirSync(destination, { recursive: true });
      const config = validateConfig(
        JSON5.parse(readFileSync(join(source, "wrangler.jsonc"), "utf8")),
        target,
      );
      if (target.runtimeVars) {
        config.main = "dist/index.js";
      }
      writeFileSync(join(destination, "wrangler.json"), JSON.stringify(config));
      cpSync(join(source, "dist"), join(destination, "dist"), { recursive: true });
    }
    if (!webOnly) {
      const source = join(workspace, MIGRATIONS_DIRECTORY, "migrations");
      const destination = join(directory, MIGRATIONS_DIRECTORY, "migrations");
      mkdirSync(destination);
      for (const file of readdirSync(source, { withFileTypes: true })) {
        if (file.isFile() && file.name.endsWith(".sql")) {
          cpSync(join(source, file.name), join(destination, file.name));
        }
      }
    }
    checkLayout(directory, sha, webOnly);
    writeFileSync(
      join(directory, MANIFEST),
      JSON.stringify({ schema: 1, mode: MODE, origin, sha, webOnly }),
    );
    const output = resolve(archive);
    tar(["-czf", output, "-C", directory, MANIFEST, "apps"]);
    checkTar(output);
    return { digest: await digest(output), buildAttempt: origin.attempt };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

export async function withVerifiedArtifact<T>(
  archive: string,
  expectedDigest: string,
  sha: string,
  buildAttempt: string,
  use: (directory: string, webOnly: boolean) => T | Promise<T>,
): Promise<T> {
  if ((await digest(archive)) !== expectedDigest)
    throw new Error("Release archive digest mismatch");
  checkTar(archive);
  const directory = mkdtempSync(join(tmpdir(), "sigo-release-verified-"));
  try {
    tar(["--no-same-owner", "--no-same-permissions", "-xzf", archive, "-C", directory]);
    const result = manifestSchema.safeParse(json(join(directory, MANIFEST)));
    if (!result.success) {
      throw new Error(
        "Release archive manifest is invalid or does not use the official-service mode",
      );
    }
    const manifest = result.data;
    if (manifest.sha !== sha) throw new Error("Release archive candidate SHA mismatch");
    const origin = githubOrigin(buildAttempt);
    for (const key of ["workflowRef", "workflowSha", "run", "attempt"] as const) {
      if (manifest.origin[key] !== origin[key]) {
        throw new Error("Release archive trusted build origin mismatch");
      }
    }
    const webOnly = manifest.webOnly ?? false;
    checkLayout(directory, sha, webOnly);
    return await use(directory, webOnly);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
