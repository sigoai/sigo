import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import type { Board } from "./boards.ts";
import type { ConformanceRequest } from "./conformance.ts";
import { e2eSource, workbenchSource, writeDesignShot } from "./design-shots.ts";
import { parseFixture, type FixtureTarget } from "./fixtures.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "design-shots-"));
  dirs.push(dir);
  return dir;
}

const board: Board = {
  name: "TerminalSearch",
  file: "TerminalSearch.dc.html",
  title: "Desk · Terminal search",
  group: "Desktop / Web",
  axes: [{ name: "state", options: ["empty", "noMatch"] }],
  themes: ["dark", "light"],
  size: { width: 640, height: 360 },
};

function fixture(raw: string): FixtureTarget {
  const parsed = parseFixture(raw);
  if (!parsed.ok) throw new Error(parsed.problem);
  return parsed.target;
}

const request = (
  state: Record<string, string>,
  theme: string,
  raw: string,
): ConformanceRequest => ({
  board,
  shot: { file: `x.${theme}.png`, state, theme },
  fixture: fixture(raw),
  platforms: ["web"],
});

const PNG = Buffer.from("png bytes");
const E2E = "e2e:tooling/tests/terminal-search.spec.ts#browser searches current terminal";

describe("recorded design shots", () => {
  test("the e2e source answers each state with the screenshot recorded for that board state and theme", async () => {
    const dir = tempDir();
    writeDesignShot(
      dir,
      { board: "TerminalSearch", state: { state: "empty", extra: "x" }, theme: "dark" },
      PNG,
    );
    const captures = await e2eSource(dir).capture([
      request({ state: "empty" }, "dark", E2E),
      request({ state: "empty" }, "light", E2E),
      request({ state: "noMatch" }, "dark", E2E),
    ]);
    expect(captures[0]).toEqual({ status: "captured", png: PNG });
    expect(captures[1]).toMatchObject({ status: "missing" });
    expect(captures[2]).toEqual({
      status: "missing",
      reason: `No e2e screenshot recorded for this state: call recordDesignShot() in "browser searches current terminal" (tooling/tests/terminal-search.spec.ts) and run it with SIGO_DESIGN_SHOTS=${dir}`,
    });
  });

  test("a later recording of the same state replaces the earlier one", async () => {
    const dir = tempDir();
    const shot = { board: "TerminalSearch", state: { state: "empty" }, theme: "dark" };
    writeDesignShot(dir, shot, Buffer.from("first"));
    writeDesignShot(dir, shot, PNG);
    const [capture] = await e2eSource(dir).capture([request({ state: "empty" }, "dark", E2E)]);
    expect(capture).toEqual({ status: "captured", png: PNG });
  });

  test("the workbench source takes Web and Desktop verification fixtures, not mobile ones", async () => {
    const dir = tempDir();
    writeDesignShot(
      dir,
      { board: "TerminalSearch", state: { state: "noMatch" }, theme: "light" },
      PNG,
    );
    const source = workbenchSource(dir);
    expect(source).toMatchObject({ kind: "manual", crop: true });
    expect(source.accepts?.(fixture("manual:verify-web"))).toBe(true);
    expect(source.accepts?.(fixture("manual:verify-desktop"))).toBe(true);
    expect(source.accepts?.(fixture("manual:verify-mobile"))).toBe(false);
    const captures = await source.capture([
      request({ state: "noMatch" }, "light", "manual:verify-desktop"),
      request({ state: "empty" }, "light", "manual:verify-web"),
    ]);
    expect(captures[0]).toEqual({ status: "captured", png: PNG });
    expect(captures[1]).toEqual({
      status: "missing",
      reason: `No workbench screenshot recorded for this state: record it with recordDesignShot() from pnpm design:capture or a verify-web run (SIGO_DESIGN_SHOTS=${dir})`,
    });
  });

  test("an empty or absent store makes every state missing", async () => {
    const captures = await e2eSource(join(tempDir(), "absent")).capture([
      request({ state: "empty" }, "dark", E2E),
    ]);
    expect(captures).toMatchObject([{ status: "missing" }]);
  });

  test("malformed records are skipped, but a record the store cannot read is an error", async () => {
    const dir = tempDir();
    const shot = { board: "TerminalSearch", state: { state: "empty" }, theme: "dark" };
    writeDesignShot(dir, shot, PNG);
    writeFileSync(join(dir, "TerminalSearch", "broken.json"), "{ not json");
    writeFileSync(join(dir, "TerminalSearch", "other.json"), JSON.stringify({ board: 1 }));
    const [capture] = await e2eSource(dir).capture([request({ state: "empty" }, "dark", E2E)]);
    expect(capture).toEqual({ status: "captured", png: PNG });

    const locked = join(dir, "TerminalSearch", "locked.json");
    writeFileSync(locked, JSON.stringify(shot));
    chmodSync(locked, 0o000);
    await expect(
      e2eSource(dir).capture([request({ state: "empty" }, "dark", E2E)]),
    ).rejects.toThrow(/EACCES/);
  });
});
