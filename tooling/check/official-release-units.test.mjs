import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { assertServiceReady, productionService, webCandidate } from "./desktop-release-service.mjs";
import { currentDesktop, releaseUnits } from "./official-release-units.mjs";
import { planRelease } from "./plan-official-release.mjs";
import { syncContractRangeAt } from "./sync-contract-range.mjs";

const TAG = "desktop-v0.1.10";
const desktop = { version: "0.1.10", tag: TAG, published: true };
let dir;
let base;

const runGit = (...args) =>
  execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: "pipe" }).trim();

function write(file, text) {
  const target = path.join(dir, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, text);
}

/** Commits a tree with this Environment protocol, sync contract and oldest served contract. */
function commit(protocol, contract, oldest) {
  write(
    "crates/sigo-protocol/src/lib.rs",
    `pub const SUPPORTED_PROTOCOL_VERSIONS: &[u32] = &[${protocol}];\n`,
  );
  write(
    "contexts/environment/src/protocol.ts",
    `return { protocolVersion: [${protocol}], features: [] };\n`,
  );
  write(
    "contexts/workspaces/src/contract/sync-contract-version.ts",
    `export const WORKSPACE_SYNC_CONTRACT_VERSION = ${contract};\n${
      oldest ? `export const WORKSPACE_SYNC_CONTRACT_OLDEST_VERSION = ${oldest};\n` : ""
    }`,
  );
  runGit("add", ".");
  runGit("commit", "-q", "--allow-empty", "-m", "Change");
  return runGit("rev-parse", "HEAD");
}

const both = (sha) => ({ service: sha, web: sha });
const units = (candidate, options = {}) =>
  releaseUnits(dir, { candidate, scope: "all", live: both(base), desktop, ...options });

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "sigo-release-units-"));
  runGit("init", "-q", "-b", "main");
  runGit("config", "user.email", "tests@example.com");
  runGit("config", "user.name", "Sigo tests");
  runGit("config", "commit.gpgsign", "false");
  base = commit(4, 2);
  runGit("tag", TAG);
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

test("a pinned client release can only move Web against its unchanged Service", () => {
  runGit("switch", "-c", "release/workspace-v5");
  const candidate = commit(5, 2);
  runGit("update-ref", "refs/remotes/origin/release/workspace-v5", candidate);
  runGit("switch", "main");
  const snapshot = { status: "verified", shas: both(base) };
  const plan = (units) => planRelease(dir, candidate, units, snapshot);
  runGit("update-ref", "refs/remotes/origin/main", base);
  expect(() => plan(["web"])).toThrow("not on main");
  write("tooling/check/client-release.json", JSON.stringify({ candidate, service: base }));
  const approved = commit(5, 3, 2);
  runGit("update-ref", "refs/remotes/origin/main", approved);
  expect(plan(["web"]).units).toEqual(["web"]);
  expect(() => plan(["service"])).toThrow("only publish Web");
  expect(() => planRelease(dir, candidate, ["web"], { ...snapshot, shas: both(approved) })).toThrow(
    "approved Service",
  );
  expect(webCandidate(dir, { desktop: candidate, service: base })).toBe(candidate);
});

describe("an official release", () => {
  test("moves the Service and Web while Desktop speaks the protocol", () => {
    expect(units(commit(4, 2, 2))).toEqual({ units: ["service", "web"], notice: null });
  });

  test("moves the Service and holds Web when both versions are raised", () => {
    const next = units(commit(9, 4, 2));
    expect(next.units).toEqual(["service"]);
    expect(next.notice).toContain("Environment protocol 9, and Desktop 0.1.10 speaks 4");
  });

  test("never lets the Service drop the contract of Desktop or of the live Web", () => {
    expect(() => units(commit(4, 3, 3))).toThrow("contracts 3 to 3, but Desktop 0.1.10 speaks 2");
    const next = commit(9, 3, 3);
    runGit("tag", "desktop-v0.1.11", next);
    const newer = { version: "0.1.11", tag: "desktop-v0.1.11", published: true };
    expect(() => units(next, { scope: "service", desktop: newer })).toThrow("Web in production");
    expect(units(next, { desktop: newer }).units).toEqual(["service", "web"]);
  });

  test("lets Web out for an urgent fix, or when production has the protocol already", () => {
    const next = commit(9, 2, 2);
    expect(units(next, { aheadOfDesktop: true }).units).toEqual(["service", "web"]);
    expect(units(next, { live: { service: base, web: next } }).units).toEqual(["service", "web"]);
  });

  test("lets Web alone follow a newer Service, and does nothing when it is there already", () => {
    const web = commit(4, 2, 2);
    const service = commit(9, 3, 2);
    const live = { service, web: base };
    expect(units(web, { scope: "web", live }).units).toEqual(["web"]);
    const again = units(web, { scope: "web", live: { service, web } });
    expect(again).toMatchObject({ units: [], notice: expect.stringContaining("already has") });
    // Web never goes ahead of the Service it talks to.
    expect(() => units(service, { scope: "web", aheadOfDesktop: true })).toThrow(
      "this Web speaks 3",
    );
  });

  test("leaves out what production has already, unless a person asks for it again", () => {
    const older = commit(4, 2, 2);
    const newer = commit(4, 2, 2);
    const skip = (candidate, live) => units(candidate, { live, skipReleased: true });
    expect(skip(older, both(older))).toEqual({
      units: [],
      notice: `Already in production: service, web at ${older} or later.`,
    });
    expect(skip(older, both(newer)).units).toEqual([]);
    expect(skip(newer, { service: newer, web: older }).units).toEqual(["web"]);
    expect(skip(newer, both(older)).units).toEqual(["service", "web"]);
    expect(units(older, { live: both(older) }).units).toEqual(["service", "web"]);
  });

  test("releases the Service while the Desktop feed is down, and holds Web", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const down = await currentDesktop(dir, async () => new Response("", { status: 503 }));
    expect(down).toEqual({ version: "0.1.10", tag: TAG, published: false });
    expect(units(commit(4, 2, 2), { desktop: down })).toMatchObject({
      units: ["service"],
      notice: expect.stringContaining("could not be read"),
    });
  });
});

describe("a Desktop release", () => {
  test("needs a production Service that serves its contract", () => {
    const next = commit(9, 4, 2);
    expect(() => assertServiceReady(dir, { desktop: next, service: base })).toThrow(
      "contract 4, but production",
    );
    expect(() => assertServiceReady(dir, { desktop: next, service: next })).not.toThrow();
    expect(() => assertServiceReady(dir, { desktop: TAG, service: next })).not.toThrow();
  });

  test("releases Web from production's commit, or from its own when production is ahead", () => {
    expect(webCandidate(dir, { desktop: TAG, service: commit(4, 3, 2) })).toMatch(/^[0-9a-f]{40}$/);
    const sameProtocol = commit(4, 3, 2);
    expect(webCandidate(dir, { desktop: TAG, service: sameProtocol })).toBe(sameProtocol);
    expect(webCandidate(dir, { desktop: TAG, service: commit(9, 3, 2) })).toBe(base);
  });

  test("stops when production does not name its commit", async () => {
    await expect(productionService(async () => Response.json({ sha: "dev" }))).rejects.toThrow(
      "names no commit",
    );
  });
});

test("the backup exception is for one Service candidate that brings no D1 migration", () => {
  const repair = commit(4, 2);
  runGit("update-ref", "refs/remotes/origin/main", repair);
  const snapshot = { status: "verified", shas: both(base), token: "a".repeat(64) };
  const plan = (candidate, acceptMissingCoverageFor, released = ["service"]) =>
    planRelease(dir, candidate, released, snapshot, { acceptMissingCoverageFor });
  expect(plan(repair, repair)).toMatchObject({ acceptMissingCoverageFor: repair });
  expect(plan(repair, "")).not.toHaveProperty("acceptMissingCoverageFor");
  expect(() => plan(repair, base)).toThrow("must match the full release candidate SHA");
  expect(() => plan(repair, repair, ["web"])).toThrow("new version of a live Service");

  write("apps/server/migrations/0051_more.sql", "SELECT 1;\n");
  const migrating = commit(4, 2);
  runGit("update-ref", "refs/remotes/origin/main", migrating);
  expect(() => plan(migrating, migrating)).toThrow("cannot bring D1 migrations");
  expect(plan(migrating, "")).toMatchObject({ candidate: migrating });
});

test("a tree states one valid range, and an older tree only its own version", () => {
  expect(syncContractRangeAt(dir, base)).toEqual({ oldest: 2, version: 2 });
  expect(syncContractRangeAt(dir, commit(4, 4, 3))).toEqual({ oldest: 3, version: 4 });
  expect(() => syncContractRangeAt(dir, commit(4, 4, 5))).toThrow("valid oldest");
  expect(() => syncContractRangeAt(dir, commit(4, '"x"'))).toThrow("does not state one");
});
