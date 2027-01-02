import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, expect, it } from "vitest";

import { writeWorkspace } from "./workspace-fixture.ts";

const CLI = fileURLToPath(new URL("./cli.ts", import.meta.url));
const SHA = "2222222222222222222222222222222222222222";
let workspace: string;

beforeAll(() => {
  workspace = mkdtempSync(join(tmpdir(), "sigo-release-pack-"));
  writeWorkspace(workspace, SHA);
});

afterAll(() => {
  rmSync(workspace, { recursive: true, force: true });
});

function pack(env: Record<string, string> = {}) {
  const archive = join(workspace, "release.tar.gz");
  const args = ["pack-artifact", "--workspace", workspace, "--archive", archive, "--sha", SHA];
  const result = spawnSync(process.execPath, [CLI, ...args], {
    env: { PATH: process.env["PATH"], SIGO_LOCAL_RELEASE: "local-20270102-231500", ...env },
    encoding: "utf8",
  });
  return { archive, result };
}

it("packages just the Web Worker for a client release", () => {
  const { archive, result } = pack({ WEB_ONLY: "true" });
  expect(result.status).toBe(0);
  const entries = spawnSync("tar", ["-tzf", archive], { encoding: "utf8" }).stdout;
  expect(entries).toContain("apps/web/dist/version.json");
  expect(entries).not.toMatch(/apps\/(server|relay)/u);
});

it("preserves the Browser Run binding only in staged and production API configs", () => {
  const { archive } = pack();
  for (const target of ["server", "web", "relay"]) {
    const extracted = spawnSync("tar", ["-xOzf", archive, `apps/${target}/wrangler.json`], {
      encoding: "utf8",
    });
    expect(extracted.status).toBe(0);
    const config = JSON.parse(extracted.stdout);
    const browser = target === "server" ? { binding: "EXPLAINER_BROWSER" } : undefined;
    expect(config.browser).toBeUndefined();
    expect(config.env.staging.browser).toEqual(browser);
    expect(config.env.production.browser).toEqual(browser);
  }
});

it("refuses a GitHub run that claims to be a local release", () => {
  const { result } = pack({ GITHUB_ACTIONS: "true" });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("A GitHub run cannot be a local release");
});
