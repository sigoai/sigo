import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, expect, it } from "vitest";

const CLI = fileURLToPath(new URL("./cli.ts", import.meta.url));
const SHA = "2222222222222222222222222222222222222222";
const WORKFLOW_SHA = "1111111111111111111111111111111111111111";
const WORKFLOW_REF = "sigoai/sigo/.github/workflows/release.yml@refs/heads/main";
let directory: string;
let archive: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "sigo-artifact-"));
  archive = join(directory, "release.tar.gz");
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

function verify(digest = createHash("sha256").update(readFileSync(archive)).digest("hex")) {
  return spawnSync(
    process.execPath,
    [
      CLI,
      "verify-artifact",
      "--archive",
      archive,
      "--digest",
      digest,
      "--sha",
      SHA,
      "--build-attempt",
      "2",
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        GITHUB_REPOSITORY: "sigoai/sigo",
        GITHUB_REF: "refs/heads/main",
        GITHUB_RUN_ID: "42",
        GITHUB_WORKFLOW_REF: WORKFLOW_REF,
        GITHUB_WORKFLOW_SHA: WORKFLOW_SHA,
      },
    },
  );
}

function archiveManifest() {
  const tar = spawnSync("tar", ["-czf", archive, "-C", directory, "release.json"], {
    encoding: "utf8",
  });
  if (tar.status !== 0) throw new Error(tar.stderr);
}

it("rejects an archive digest mismatch before reading its contents", () => {
  const digest = createHash("sha256").update("original").digest("hex");
  writeFileSync(archive, "tampered");

  const result = verify(digest);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Release archive digest mismatch");
});

it("rejects a matching digest with the wrong release mode", () => {
  writeFileSync(
    join(directory, "release.json"),
    JSON.stringify({
      schema: 1,
      mode: "self-host",
      sha: SHA,
      origin: {
        repository: "sigoai/sigo",
        ref: "refs/heads/main",
        workflowRef: WORKFLOW_REF,
        workflowSha: WORKFLOW_SHA,
        run: "42",
        attempt: "2",
      },
    }),
  );
  archiveManifest();

  const result = verify();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("does not use the official-service mode");
});

it("refuses archive links even when the digest matches", () => {
  symlinkSync("../elsewhere", join(directory, "release.json"));
  archiveManifest();

  const result = verify();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Release archive contains a link or special file");
});

it.each([
  ["text_blobs", { BLOB: "outside.txt" }],
  ["data_blobs", { BLOB: "outside.bin" }],
  ["unsafe", { capnp: { compiled_schema: "outside.bin" } }],
  ["assets", { directory: "./dist", binding: "ASSETS", unexpected: "outside.txt" }],
])("rejects file inputs or unsupported binding options in %s", (field, value) => {
  writeFileSync(
    join(directory, "release.json"),
    JSON.stringify({
      schema: 1,
      mode: "official-service",
      sha: SHA,
      origin: {
        repository: "sigoai/sigo",
        ref: "refs/heads/main",
        workflowRef: WORKFLOW_REF,
        workflowSha: WORKFLOW_SHA,
        run: "42",
        attempt: "2",
      },
    }),
  );
  for (const target of ["web", "relay", "server"]) {
    const app = join(directory, "apps", target);
    mkdirSync(join(app, "dist"), { recursive: true });
    const config = target === "web" ? {} : { main: "dist/index.js" };
    writeFileSync(
      join(app, "wrangler.json"),
      JSON.stringify({
        ...config,
        env:
          target === "server"
            ? {
                staging: {
                  vars: { SIGO_WORKSPACE_ISOLATION: "1" },
                  services: [
                    { binding: "WORKSPACE_FILE_ARCHIVE", service: "sigo-workspace-files-staging" },
                    { binding: "WORKSPACE_BACKUPS", service: "sigo-workspace-backups-staging" },
                  ],
                },
                production: {
                  vars: { SIGO_WORKSPACE_ISOLATION: "1" },
                  services: [
                    { binding: "WORKSPACE_FILE_ARCHIVE", service: "sigo-workspace-files" },
                    { binding: "WORKSPACE_BACKUPS", service: "sigo-workspace-backups" },
                  ],
                },
              }
            : { staging: {}, production: {} },
      }),
    );
    if (target === "web") {
      writeFileSync(
        join(app, "dist", "version.json"),
        JSON.stringify({
          service: "sigo-web",
          sha: SHA,
          mode: "official-service",
        }),
      );
      writeFileSync(join(app, "dist", "index.html"), "<!doctype html>");
    } else {
      writeFileSync(join(app, "dist", "index.js"), "export default {};");
    }
  }
  mkdirSync(join(directory, "apps/server/migrations"));
  writeFileSync(join(directory, "apps/server/migrations/0000.sql"), "SELECT 1;");
  for (const scope of ["top-level", "staging", "production"]) {
    const target = field === "assets" ? "web" : "relay";
    const config = target === "web" ? {} : { main: "dist/index.js" };
    writeFileSync(
      join(directory, "apps", target, "wrangler.json"),
      JSON.stringify({
        ...config,
        ...(scope === "top-level" && { [field]: value }),
        env: {
          staging: scope === "staging" ? { [field]: value } : {},
          production: scope === "production" ? { [field]: value } : {},
        },
      }),
    );
    const tar = spawnSync("tar", ["-czf", archive, "-C", directory, "release.json", "apps"], {
      encoding: "utf8",
    });
    if (tar.status !== 0) throw new Error(tar.stderr);
    const result = verify();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(field);
  }
});
