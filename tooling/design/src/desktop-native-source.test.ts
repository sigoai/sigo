import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import type { Board } from "./boards.ts";
import type { ConformanceRequest } from "./conformance.ts";
import { writeDesignShot } from "./design-shots.ts";
import { desktopNativeSource } from "./desktop-native-source.ts";
import { parseFixture, type FixtureTarget } from "./fixtures.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "desktop-native-source-"));
  dirs.push(dir);
  return dir;
}

const board: Board = {
  name: "DeskStateEmptyWork",
  file: "DeskStateEmptyWork.dc.html",
  title: "Desk · Empty workbench",
  group: "Desktop / Web",
  axes: [{ name: "kind", options: ["noTerminals", "noCore"] }],
  themes: ["dark", "light"],
  size: { width: 1440, height: 900 },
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
  shot: { file: `kind-${state.kind}.${theme}.png`, state, theme },
  fixture: fixture(raw),
  platforms: ["desktop"],
});

const PNG_A = Buffer.from("png-fixture-bytes");
const PNG_B = Buffer.from("png-automation-bytes");
const FIXTURE_RAW = "desktop-native:apps/desktop/src/workbench/DeskStateEmptyWork.fixture.tsx";
const AUTOMATION_RAW =
  "desktop-native:tooling/tests/desktop-native-core-recovery.spec.ts#DP-012, DP-013 & DP-014: first launch with 0 terminals, no core, and existing terminals";

describe("desktop-native conformance source", () => {
  test("reads both fixture-matrix and automation-window screenshots from the design shot store", async () => {
    const dir = tempDir();
    writeDesignShot(
      dir,
      { board: "DeskStateEmptyWork", state: { kind: "noTerminals" }, theme: "dark" },
      PNG_A,
    );
    writeDesignShot(
      dir,
      { board: "DeskStateEmptyWork", state: { kind: "noCore" }, theme: "light" },
      PNG_B,
    );

    const source = desktopNativeSource(dir);
    expect(source).toMatchObject({ kind: "desktop-native", crop: true });

    const captures = await source.capture([
      request({ kind: "noTerminals" }, "dark", FIXTURE_RAW),
      request({ kind: "noCore" }, "light", AUTOMATION_RAW),
      request({ kind: "noTerminals" }, "light", FIXTURE_RAW),
      request({ kind: "noCore" }, "dark", AUTOMATION_RAW),
    ]);

    expect(captures[0]).toEqual({ status: "captured", png: PNG_A });
    expect(captures[1]).toEqual({ status: "captured", png: PNG_B });
    expect(captures[2]).toEqual({
      status: "missing",
      reason: expect.stringContaining("nsh test --target macos"),
    });
    expect(captures[3]).toEqual({
      status: "missing",
      reason: expect.stringContaining("sigo.automation.v1"),
    });
  });
});
