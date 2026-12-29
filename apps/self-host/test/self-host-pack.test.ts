import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, test } from "vitest";
import { unstable_readConfig } from "wrangler";

// Self-hosted bundle: the Deploy to Cloudflare button requires a self-contained directory. Generate it once from the public entrypoint (packing script),
// and assert that it carries the bindings of both official Workers (API and Relay), the D1 migrations, and all prompt metadata the button needs.

const app = fileURLToPath(new URL("..", import.meta.url).href);
const migrations = fileURLToPath(new URL("../../server/migrations", import.meta.url).href);
let out = "";

beforeAll(() => {
  out = join(mkdtempSync(join(tmpdir(), "sigo-pack-")), "self-host");
  execFileSync(process.execPath, [join(app, "scripts", "pack-self-host.ts"), out]);
});

function official(name: "server" | "relay") {
  return unstable_readConfig({
    config: fileURLToPath(new URL(`../../${name}/wrangler.jsonc`, import.meta.url).href),
  });
}
afterAll(() => rmSync(join(out, ".."), { recursive: true, force: true }));

function json(path: string) {
  return JSON.parse(readFileSync(join(out, path), "utf8")) as Record<string, unknown>;
}

describe("自建一体包", () => {
  test("Worker 配置沿用官方 binding、DO 迁移与 D1 迁移目录，入口是已打好的单文件", () => {
    const config = json("wrangler.jsonc");
    assert.equal(config["main"], "worker/index.js");
    assert.equal(config["no_bundle"], true);
    assert.deepEqual(config["compatibility_flags"], ["nodejs_compat", "enable_request_signal"]);
    assert.deepEqual(config["d1_databases"], [
      { binding: "DB", database_name: "sigo", migrations_dir: "migrations" },
    ]);
    assert.deepEqual(config["r2_buckets"], [
      { binding: "CLOUD_STORAGE", bucket_name: "sigo-cloud" },
      { binding: "EXPLAINER_CONTENT", bucket_name: "sigo-explainers" },
      { binding: "EXPLAINER_PUBLIC_CONTENT", bucket_name: "sigo-explainers-public" },
    ]);
    assert.deepEqual(config["durable_objects"], {
      bindings: [
        { name: "ENVIRONMENT_RELAY", class_name: "EnvironmentRelay" },
        { name: "CLOUD_ENVIRONMENT", class_name: "CloudEnvironmentDO" },
        { name: "WORKSPACE_STORE", class_name: "WorkspaceStore" },
        { name: "WORKSPACE_GRANTS", class_name: "WorkspaceGrants" },
        { name: "COLLAB_ROOM", class_name: "CollabRoom" },
        { name: "EXPLAINER_STORE", class_name: "ExplainerStore" },
      ],
    });
    assert.deepEqual(
      (config["migrations"] as { tag: string }[]).map(({ tag }) => tag),
      ["v1", "v2", "v3", "v4", "v5", "v6", "v7"],
    );
    // Empty strings mean fail-closed: the button prompts for each field, and account routes stay disabled until filled.
    assert.deepEqual(config["vars"], { SIGO_WEB_ORIGIN: "", SIGO_SERVICE_ORIGIN: "" });
  });

  test("带齐全部 D1 迁移，先迁移再部署", () => {
    assert.deepEqual(
      readdirSync(join(out, "migrations")),
      readdirSync(migrations).filter((file) => file.endsWith(".sql")),
    );
    const manifest = json("package.json") as { scripts: Record<string, string> };
    assert.equal(
      manifest.scripts["deploy"],
      "wrangler d1 migrations apply DB --remote && wrangler deploy",
    );
  });

  test("checks for a pre-routing installation before applying remote migrations", () => {
    const manifest = json("package.json") as { scripts: Record<string, string> };
    assert.ok(
      manifest.scripts["predeploy"]?.startsWith(
        "wrangler d1 execute DB --remote --file=check-upgrade.sql ||",
      ),
    );
    const gate = readFileSync(join(out, "check-upgrade.sql"), "utf8");
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(gate);
      db.exec("CREATE TABLE workspaces(id TEXT); INSERT INTO workspaces VALUES('old')");
      assert.throws(() => db.exec(gate), /malformed JSON/u);
      db.exec("CREATE TABLE workspace_routes(workspace_id TEXT)");
      db.exec(gate);
    } finally {
      db.close();
    }
  });

  test("the one-click bundle composes both official Workers without bindings to other Workers or domains", () => {
    const config = json("wrangler.jsonc");
    assert.equal(config["env"], undefined);
    assert.equal(config["routes"], undefined);
    assert.equal(config["services"], undefined);
    const bound = (config["durable_objects"] as { bindings: { class_name: string }[] }).bindings
      .map(({ class_name }) => class_name)
      .toSorted((a, b) => a.localeCompare(b));
    const expected = [official("server"), official("relay")]
      .flatMap(({ durable_objects }) =>
        durable_objects.bindings.map((binding: { class_name: string }) => binding.class_name),
      )
      .toSorted((a, b) => a.localeCompare(b));
    assert.deepEqual(bound, expected);
    assert.deepEqual(config["triggers"], official("server").triggers);
    assert.equal(official("server").compatibility_date, config["compatibility_date"]);
    assert.equal(official("relay").compatibility_date, config["compatibility_date"]);
  });

  test("密钥清单与变量说明覆盖服务读取的全部配置", () => {
    const secrets = readFileSync(join(out, ".dev.vars.example"), "utf8")
      .split("\n")
      .filter((line) => /^[A-Z_]+=$/.test(line))
      .map((line) => line.slice(0, -1));
    assert.deepEqual(secrets, [
      "BETTER_AUTH_SECRET",
      "GITHUB_CLIENT_ID",
      "GITHUB_CLIENT_SECRET",
      "GOOGLE_CLIENT_ID",
      "GOOGLE_CLIENT_SECRET",
      "APPLE_CLIENT_ID",
      "APPLE_APP_BUNDLE_IDENTIFIER",
      "APPLE_TEAM_ID",
      "APPLE_KEY_ID",
      "APPLE_PRIVATE_KEY",
    ]);
    const { description, cloudflare } = json("package.json") as {
      description: string;
      cloudflare: { bindings: Record<string, string> };
    };
    const han = /\p{Script=Han}/u;
    assert.doesNotMatch(description, han);
    assert.doesNotMatch(readFileSync(join(out, ".dev.vars.example"), "utf8"), han);
    for (const [key, text] of Object.entries(cloudflare.bindings)) {
      assert.ok(text.length > 0, `binding ${key} must have a description`);
      assert.doesNotMatch(text, han, `binding ${key} description must be English`);
    }
    assert.deepEqual(Object.keys(cloudflare.bindings).toSorted(), [
      "APPLE_APP_BUNDLE_IDENTIFIER",
      "APPLE_CLIENT_ID",
      "APPLE_KEY_ID",
      "APPLE_PRIVATE_KEY",
      "APPLE_TEAM_ID",
      "BETTER_AUTH_SECRET",
      "GITHUB_CLIENT_ID",
      "GITHUB_CLIENT_SECRET",
      "GOOGLE_CLIENT_ID",
      "GOOGLE_CLIENT_SECRET",
      "SIGO_SERVICE_ORIGIN",
      "SIGO_WEB_ORIGIN",
    ]);
    assert.match(readFileSync(join(out, "README.md"), "utf8"), /\/api\/auth\/callback\/github/);
  });
});

test("the default bundle discloses unverified Workspace protection and the verification checklist", () => {
  const readme = readFileSync(join(out, "README.md"), "utf8");
  assert.match(readme, /Protection unverified/u);
  assert.match(readme, /docs\/self-host.md#workspace-recovery/u);
});
