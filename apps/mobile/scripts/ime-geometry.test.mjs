import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, test } from "vitest";

// Compile the terminal view's system IME geometry and key routing with a Swift fixture.
// Geometry cases use an 8x16pt cell with cursor at column 3, row 2, so the cursor cell top-left is (24, 32).
const sharedDir = join(
  import.meta.dirname,
  "../modules/terminal-view/ios/vendor/GhosttyTerminal/Platform/Shared",
);
const swiftSources = ["TerminalIMEGeometry.swift", "TerminalIMEKeyRouting.swift"].map((name) =>
  join(sharedDir, name),
);
const casesSource = join(import.meta.dirname, "fixtures/ime-geometry/main.swift");

let workDir;
let results;

beforeAll(() => {
  workDir = mkdtempSync(join(tmpdir(), "sigo-ime-geometry-"));
  const binary = join(workDir, "ime-geometry");
  // Fixture filename must be main.swift so swiftc allows top-level code.
  execFileSync("swiftc", ["-o", binary, ...swiftSources, casesSource], {
    stdio: "pipe",
  });
  results = JSON.parse(execFileSync(binary, { encoding: "utf8" }));
}, 120_000);

afterAll(() => {
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

describe("iOS terminal IME candidate geometry", () => {
  test("places an empty preedit caret in the cursor cell", () => {
    expect(results.emptyCaret).toEqual([24, 32, 8, 16]);
  });

  test("advances one cell per ASCII preedit character regardless of Ghostty width", () => {
    expect(results.asciiCaretEnd).toEqual([40, 32, 8, 16]);
  });

  test("advances two cells per wide character", () => {
    expect(results.wideCaretMiddle).toEqual([40, 32, 8, 16]);
    expect(results.wideCaretEnd).toEqual([56, 32, 8, 16]);
    expect(results.mixedCaretEnd).toEqual([56, 32, 8, 16]);
  });

  test("counts an emoji surrogate pair as one two-cell character", () => {
    expect(results.emojiCaretEnd).toEqual([40, 32, 8, 16]);
  });

  test("covers the displayed width of the marked range", () => {
    expect(results.wideMarkedRect).toEqual([24, 32, 32, 16]);
    expect(results.wideSecondCharRect).toEqual([40, 32, 16, 16]);
    expect(results.emptyRangeRect).toEqual([32, 32, 2, 16]);
  });

  test("maps a horizontal position to the character start in UTF-16", () => {
    expect(results.indexInsideSecondWide).toBe(1);
    expect(results.indexBeforeFirst).toBe(0);
    expect(results.indexPastEnd).toBe(2);
    expect(results.indexAfterEmoji).toBe(2);
  });
});

describe("iPad hardware keyboard routing to the system IME", () => {
  test("lets letters start composition and sends other keys to the terminal", () => {
    expect(results.routing.pinyinLetter).toBe(true);
    expect(results.routing.pinyinShiftLetter).toBe(true);
    expect(results.routing.pinyinReturnIdle).toBe(false);
    expect(results.routing.pinyinDigitIdle).toBe(false);
  });

  test("routes space and backspace to the IME during composition", () => {
    expect(results.routing.pinyinSpaceComposing).toBe(true);
    expect(results.routing.pinyinBackspaceComposing).toBe(true);
  });

  test("sends Control and Command shortcuts to the terminal", () => {
    expect(results.routing.pinyinControlLetter).toBe(false);
    expect(results.routing.pinyinCommandComposing).toBe(false);
  });

  test("routes Chinese, Japanese, and Korean input to the composing IME", () => {
    expect(results.routing.japaneseLetter).toBe(true);
    expect(results.routing.koreanLetter).toBe(true);
    expect(results.routing.englishLetter).toBe(false);
    expect(results.routing.unknownLanguage).toBe(false);
  });
});
