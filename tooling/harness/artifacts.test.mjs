import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, expect, test } from "vitest";

import {
  BUILD_COMMAND,
  CLI_BUILD_COMMAND,
  hashSigoSources,
  inspectArtifact,
  recordSigoSources,
} from "./artifacts.ts";

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function write(root, files) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}

const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.test", ...args], {
    cwd,
    stdio: "pipe",
  });

function repository(files) {
  const root = mkdtempSync(join(tmpdir(), "sigo-artifacts-"));
  roots.push(root);
  write(root, files);
  git(root, "init", "--quiet");
  git(root, "add", ".");
  git(root, "commit", "--quiet", "-m", "Sources");
  return root;
}

/** A repository whose Turbo reports these hashes for the current sources. */
function setHashes(root, hashes) {
  const packages = { web: "@sigo/web", server: "@sigo/server", relay: "@sigo/relay-worker" };
  const tasks = Object.entries(packages).map(([app, name]) => ({
    taskId: `${name}#build`,
    hash: hashes[app] ?? "one",
    directory: `apps/${app}`,
  }));
  write(root, {
    "node_modules/.bin/turbo": `#!/bin/sh\ncat <<'JSON'\n${JSON.stringify({ tasks })}\nJSON\n`,
  });
  chmodSync(join(root, "node_modules/.bin/turbo"), 0o755);
}

const build = (root, app, hash) =>
  write(root, { [`apps/${app}/dist/index.js`]: "", [`apps/${app}/.turbo/build-hash`]: hash });

test("a build is current only while its recorded hash is the hash of the sources", async () => {
  const root = repository({ "README.md": "" });
  setHashes(root, {});
  expect(await inspectArtifact("web", { root })).toEqual({
    current: false,
    detail: "apps/web/dist is missing",
    remedy: BUILD_COMMAND,
  });
  write(root, { "apps/web/dist/index.html": "" });
  const stale = {
    current: false,
    detail: "apps/web/dist was not built from the current sources",
    remedy: BUILD_COMMAND,
  };
  // No record means that nobody knows.
  expect(await inspectArtifact("web", { root })).toEqual(stale);
  build(root, "web", "one");
  expect(await inspectArtifact("web", { root })).toMatchObject({ current: true, remedy: null });
  setHashes(root, { web: "two" });
  expect(await inspectArtifact("web", { root })).toEqual(stale);
});

test("the Workers are current only together", async () => {
  const root = repository({ "README.md": "" });
  setHashes(root, { relay: "two" });
  build(root, "server", "one");
  build(root, "relay", "one");
  expect(await inspectArtifact("workers", { root })).toMatchObject({
    current: false,
    detail: "apps/relay/dist was not built from the current sources",
  });
  build(root, "relay", "two");
  expect(await inspectArtifact("workers", { root })).toMatchObject({ current: true });
});

const SOURCE = "crates/sigo/src/main.rs";

async function buildSigo(root, binary) {
  write(root, { "target/release/sigo": binary });
  recordSigoSources(await hashSigoSources(root), root);
}

test("sigo is stale when a source file changes, appears, or disappears", async () => {
  const root = repository({ ".gitignore": "target/", [SOURCE]: "one" });
  const inspect = () => inspectArtifact("sigo", { root });
  const stale = (detail) => ({ current: false, detail, remedy: CLI_BUILD_COMMAND });
  expect(await inspect()).toEqual(stale("target/release/sigo is missing"));
  await buildSigo(root, "binary one");
  expect(await inspect()).toMatchObject({ current: true, remedy: null });

  write(root, { [SOURCE]: "two" });
  expect(await inspect()).toEqual(stale(`target/release/sigo was built before ${SOURCE} changed`));
  // As Git does on the way back to a branch: the old content with a new modification time.
  write(root, { [SOURCE]: "one", "crates/sigo/tests/cli.rs": "a test is not a source" });
  expect(await inspect()).toMatchObject({ current: true });

  const added = "crates/sigo/src/added.rs";
  write(root, { [added]: "" });
  expect(await inspect()).toEqual(stale(`target/release/sigo was built before ${added} changed`));
  rmSync(join(root, added));
  rmSync(join(root, SOURCE));
  expect(await inspect()).toEqual(stale(`target/release/sigo was built before ${SOURCE} changed`));
});

test("sigo is stale when the model catalog embedded by Rust changes", async () => {
  const catalog = "contexts/model-access/src/listed-models.json";
  const root = repository({ ".gitignore": "target/", [catalog]: "{}" });
  await buildSigo(root, "binary");
  write(root, { [catalog]: '{"provider":[]}' });
  expect(await inspectArtifact("sigo", { root })).toMatchObject({
    current: false,
    detail: `target/release/sigo was built before ${catalog} changed`,
  });
});

test("sigo is stale without the record of this very binary", async () => {
  const root = repository({ ".gitignore": "target/", [SOURCE]: "one" });
  const unknown = { current: false, detail: "target/release/sigo has no record of its sources" };
  write(root, { "target/release/sigo": "copied without its record" });
  expect(await inspectArtifact("sigo", { root })).toMatchObject(unknown);
  await buildSigo(root, "binary one");
  write(root, { "target/release/sigo": "binary two" });
  expect(await inspectArtifact("sigo", { root })).toMatchObject(unknown);
});
