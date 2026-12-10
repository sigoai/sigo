import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, test } from "vitest";

import { generateDesign } from "./generate.ts";

// Drives the canvas publish commands through the design CLI against a minimal design directory in a temp repo.
const CLI = join(dirname(fileURLToPath(import.meta.url)), "cli.ts");
const CANVAS_URL = "https://canvas.example/artifact/fixture";
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function write(root: string, path: string, content: string) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

const board = (title: string) => `<x-dc><article>{{title}}</article></x-dc>
<script type="text/x-dc" data-dc-script data-props='{"$preview":{}}'>
class Component extends DCLogic { renderVals() { return { title: '${title}' }; } }
</script>`;

const README = `# Design

<!-- design:boards:start -->
<!-- design:boards:end -->

## Exceptions to the boards

<!-- design:exceptions:start -->
<!-- design:exceptions:end -->
`;

/** Writes the boards, canvas.json, manifest, and generated README/spec so design:check passes. */
function writeBoards(root: string, boards: Record<string, string>) {
  const names = Object.keys(boards);
  for (const name of names) write(root, `docs/design/${name}.dc.html`, board(boards[name]!));
  write(
    root,
    "docs/design/canvas.json",
    JSON.stringify({
      boards: Object.fromEntries(
        names.map((name) => [`${name}.dc.html`, { title: `iOS · ${name}` }]),
      ),
    }),
  );
  write(
    root,
    "docs/design/manifest.json",
    JSON.stringify({
      entries: names.map((name) => ({
        board: name,
        state: {},
        platform: "ios",
        target: {},
        status: "not-started",
      })),
    }),
  );
  generateDesign(root);
}

function run(root: string, ...args: string[]) {
  return runWith({}, root, ...args);
}

function runWith(env: Record<string, string>, root: string, ...args: string[]) {
  const { SIGO_DESIGN_CANVAS_URL: _unused, ...inherited } = process.env;
  const result = spawnSync(process.execPath, [CLI, ...args, "--root", root], {
    encoding: "utf8",
    env: { ...inherited, ...env },
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** A repo whose canvas record matches IOSOne and IOSTwo as published at version v1. */
function publishedRepo() {
  const root = mkdtempSync(join(tmpdir(), "canvas-publish-"));
  roots.push(root);
  write(root, "docs/design/README.md", README);
  write(root, "docs/design/canvas-stylesheets.json", JSON.stringify({ sheets: [] }));
  writeBoards(root, { IOSOne: "One", IOSTwo: "Two" });
  write(
    root,
    "docs/design/canvas-sync.json",
    JSON.stringify({ url: CANVAS_URL, version: "v0", files: {} }),
  );
  expect(run(root, "sync:record", "v1").code).toBe(0);
  return root;
}

type Prepared = {
  canvas: string | null;
  baseVersion: string | null;
  stagingDir: string;
  files: Record<string, string | null>;
  recorded: Record<string, string | null>;
};

function prepare(root: string, ...args: string[]) {
  const result = run(root, "publish:prepare", "--json", ...args);
  expect(result.stderr).toBe("");
  expect(result.code).toBe(0);
  return JSON.parse(result.stdout) as Prepared;
}

function stagedFiles(dir: string): string[] {
  return readdirSync(join(dir, "project")).sort();
}

describe("design publish:prepare", () => {
  test("refuses with a non-zero exit and no staging directory when design:check fails", () => {
    const root = publishedRepo();
    write(root, "docs/design/IOSOne.dc.html", board("Changed"));
    write(root, "docs/design/IOSGhost.dc.html", board("Unregistered"));
    const out = join(root, ".scratch/canvas-publish");

    const result = run(root, "publish:prepare", "--json", "--out", out);

    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("design:check");
    expect(existsSync(out)).toBe(false);
  });

  test("stages only the changed boards under project/ and reports canvas, base version, and recorded hashes", () => {
    const root = publishedRepo();
    const before = JSON.parse(readFileSync(join(root, "docs/design/canvas-sync.json"), "utf8"));
    write(root, "docs/design/IOSOne.dc.html", board("Changed"));
    generateDesign(root);

    const prepared = prepare(root);

    expect(prepared.canvas).toBe(CANVAS_URL);
    expect(prepared.baseVersion).toBe("v1");
    expect(stagedFiles(prepared.stagingDir)).toEqual(["IOSOne.dc.html"]);
    expect(prepared.files).toEqual({
      "project/IOSOne.dc.html": join(prepared.stagingDir, "project/IOSOne.dc.html"),
    });
    expect(readFileSync(join(prepared.stagingDir, "project/IOSOne.dc.html"), "utf8")).toBe(
      board("Changed"),
    );
    expect(prepared.recorded).toEqual({
      "project/IOSOne.dc.html": before.files["IOSOne.dc.html"],
    });
  });

  test("lists canvas.json with a new board even when its own hash is unchanged", () => {
    const root = publishedRepo();
    writeBoards(root, { IOSOne: "One", IOSTwo: "Two", IOSThree: "Three" });
    expect(run(root, "sync:record", "v2").code).toBe(0);
    // The index was already published with the new entry, but the board file itself never was.
    const record = JSON.parse(readFileSync(join(root, "docs/design/canvas-sync.json"), "utf8"));
    delete record.files["IOSThree.dc.html"];
    write(root, "docs/design/canvas-sync.json", JSON.stringify(record));

    const prepared = prepare(root);

    expect(stagedFiles(prepared.stagingDir)).toEqual(["IOSThree.dc.html", "canvas.json"]);
    expect(prepared.recorded).toEqual({
      "project/IOSThree.dc.html": null,
      "project/canvas.json": record.files["canvas.json"],
    });
  });

  test("takes the canvas address from SIGO_DESIGN_CANVAS_URL when the record has none", () => {
    const root = publishedRepo();
    const record = JSON.parse(readFileSync(join(root, "docs/design/canvas-sync.json"), "utf8"));
    delete record.url;
    write(root, "docs/design/canvas-sync.json", JSON.stringify(record));

    const unset = run(root, "publish:prepare");
    expect(unset.code).toBe(0);
    expect(unset.stdout).toContain("publish is Unverified");

    const result = runWith(
      { SIGO_DESIGN_CANVAS_URL: CANVAS_URL },
      root,
      "publish:prepare",
      "--json",
    );
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout).canvas).toBe(CANVAS_URL);
  });

  test("defaults the staging directory to the ignored .scratch folder and refuses a tracked path", () => {
    const root = publishedRepo();
    write(root, "docs/design/IOSOne.dc.html", board("Changed"));
    generateDesign(root);

    const prepared = prepare(root);
    expect(prepared.stagingDir.startsWith(join(root, ".scratch") + "/")).toBe(true);

    const tracked = run(root, "publish:prepare", "--out", join(root, "docs/design/staging"));
    expect(tracked.code).not.toBe(0);
    expect(existsSync(join(root, "docs/design/staging"))).toBe(false);

    const outside = mkdtempSync(join(tmpdir(), "canvas-staging-"));
    roots.push(outside);
    expect(prepare(root, "--out", join(outside, "stage")).stagingDir).toBe(join(outside, "stage"));
  });
});

describe("design publish:compare", () => {
  function liveCopy(root: string, names: string[]) {
    const dir = mkdtempSync(join(tmpdir(), "canvas-live-"));
    roots.push(dir);
    for (const name of names) {
      write(dir, `project/${name}`, readFileSync(join(root, "docs/design", name), "utf8"));
    }
    return dir;
  }

  test("reports a match when the live files hash to the recorded values", () => {
    const root = publishedRepo();
    const live = liveCopy(root, ["IOSOne.dc.html", "canvas.json"]);
    write(root, "docs/design/IOSOne.dc.html", board("Local change"));

    const result = run(root, "publish:compare", live, "--json");

    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      status: "match",
      compared: ["project/IOSOne.dc.html", "project/canvas.json"],
      alreadyPublished: [],
      conflicts: [],
    });
  });

  test("treats a live file equal to the local board as already published, not a conflict", () => {
    const root = publishedRepo();
    write(root, "docs/design/IOSOne.dc.html", board("Published elsewhere"));
    generateDesign(root);
    const live = liveCopy(root, ["IOSOne.dc.html"]);

    const result = run(root, "publish:compare", live, "--json");

    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      status: "match",
      compared: ["project/IOSOne.dc.html"],
      alreadyPublished: ["project/IOSOne.dc.html"],
      conflicts: [],
    });
    const human = run(root, "publish:compare", live);
    expect(human.code).toBe(0);
    expect(human.stdout).toMatch(/already published/i);
  });

  test("lists the files changed on the canvas since the record and exits non-zero", () => {
    const root = publishedRepo();
    const live = liveCopy(root, ["IOSOne.dc.html", "IOSTwo.dc.html"]);
    write(live, "project/IOSTwo.dc.html", board("Edited on the canvas"));
    write(live, "project/IOSNew.dc.html", board("Added on the canvas"));

    const result = run(root, "publish:compare", live, "--json");

    expect(result.code).not.toBe(0);
    const report = JSON.parse(result.stdout);
    expect(report.status).toBe("conflict");
    expect(report.conflicts.map((conflict: { path: string }) => conflict.path)).toEqual([
      "project/IOSNew.dc.html",
      "project/IOSTwo.dc.html",
    ]);

    const human = run(root, "publish:compare", live);
    expect(human.code).not.toBe(0);
    expect(human.stdout + human.stderr).toContain("project/IOSTwo.dc.html");
  });
});

describe("design sync:record", () => {
  test("keeps the canvas address next to the new version", () => {
    const root = publishedRepo();
    expect(run(root, "sync:record", "v2").code).toBe(0);
    const record = JSON.parse(readFileSync(join(root, "docs/design/canvas-sync.json"), "utf8"));
    expect(record.url).toBe(CANVAS_URL);
    expect(record.version).toBe("v2");
    expect(Object.keys(record)).toEqual(["$comment", "url", "version", "files"]);
  });
});
