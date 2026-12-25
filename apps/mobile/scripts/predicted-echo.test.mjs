import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, expect, test } from "vitest";

// Compile the iOS terminal's echo prediction with a Swift fixture. Every scenario starts at the prompt `$ ` in a
// 20-column terminal and lists the text that is drawn at the cursor after each step.
const sharedDir = join(
  import.meta.dirname,
  "../modules/terminal-view/ios/vendor/GhosttyTerminal/Platform/Shared",
);

let workDir;
let binary;

beforeAll(() => {
  workDir = mkdtempSync(join(tmpdir(), "sigo-predicted-echo-"));
  binary = join(workDir, "predicted-echo");
  execFileSync(
    "swiftc",
    [
      "-o",
      binary,
      join(sharedDir, "TerminalIMEGeometry.swift"),
      join(sharedDir, "PredictedEcho.swift"),
      join(sharedDir, "TerminalOutputBoundary.swift"),
      join(import.meta.dirname, "fixtures/predicted-echo/main.swift"),
    ],
    { stdio: "pipe" },
  );
}, 120_000);

afterAll(() => {
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

const type = (text, at) => ({ kind: "type", text, at });
const backspace = (at) => ({ kind: "delete", at });
const other = (at) => ({ kind: "other", at });
const screen = (text, at, row = 0) => ({ kind: "screen", text, row, at });
const wait = (at) => ({ kind: "wait", at });

function run(...steps) {
  return JSON.parse(execFileSync(binary, { input: JSON.stringify({ steps }), encoding: "utf8" }));
}

/** Whether synchronized output may begin before each chunk of output and end after it. */
function framed(...chunks) {
  const output = chunks.map((chunk) => Buffer.from(chunk).toString("base64"));
  return JSON.parse(execFileSync(binary, { input: JSON.stringify({ output }), encoding: "utf8" }));
}

/** The program echoed the first key of the line after 300 ms. */
const echoing = [type("l", 0), screen("$ l", 0.3)];

test("draws keys at once after the program echoed the first one, and drops each as it arrives", () => {
  expect(
    run(
      ...echoing,
      type("s", 0.4),
      type(" ", 0.5),
      screen("$ ls", 0.7),
      type("-", 0.75),
      screen("$ ls ", 0.8),
      screen("$ ls -", 1.05),
    ),
  ).toEqual(["", "", "s", "s ", " ", " -", "-", ""]);
});

test("draws text committed by an IME, which takes two cells a character", () => {
  expect(run(type("你好", 0), screen("$ 你好", 0.3), type("世界", 0.4))).toEqual(["", "", "世界"]);
});

test("never draws what a password prompt leaves out", () => {
  expect(run(type("s", 0), type("e", 0.2), screen("$ ", 0.3), type("c", 0.4), wait(4))).toEqual([
    "",
    "",
    "",
    "",
    "",
  ]);
});

test("never draws masked input or the commands of a modal editor", () => {
  expect(run(type("s", 0), screen("$ *", 0.3), type("e", 0.4))).toEqual(["", "", ""]);
  expect(run(type("w", 0), screen("$ some words", 0.3), type("w", 0.4))).toEqual(["", "", ""]);
});

test("Backspace takes back a drawn key, and stays quiet while an echoed one is being removed", () => {
  expect(
    run(
      ...echoing,
      type("s", 0.4),
      type("x", 0.45),
      backspace(0.5),
      screen("$ ls", 0.7),
      screen("$ lsx", 0.75),
      screen("$ ls", 0.8),
      backspace(0.9),
      screen("$ l", 1.2),
      type("a", 1.3),
    ),
  ).toEqual(["", "", "s", "sx", "s", "", "", "", "", "", "a"]);
});

test("Enter keeps the drawn text until its line is on screen, then starts over on the next line", () => {
  expect(
    run(
      ...echoing,
      type("s", 0.4),
      type("\n", 0.45),
      type("p", 0.5),
      screen("$ ls", 0.7),
      screen("$ ", 0.75, 1),
      screen("$ p", 0.8, 1),
      type("w", 0.9),
    ),
  ).toEqual(["", "", "s", "s", "s", "", "", "", "w"]);
});

test("an Enter echoed together with its line leaves nothing behind", () => {
  expect(run(...echoing, type("s", 0.4), type("\n", 0.45), screen("$ ", 0.75, 3))).toEqual([
    "",
    "",
    "s",
    "s",
    "",
  ]);
});

test("hides the text while the program draws something else, and gives up when no echo comes", () => {
  expect(run(...echoing, type("s", 0.4), screen("other", 0.6), wait(4), type("x", 4.1))).toEqual([
    "",
    "",
    "s",
    "",
    "",
    "",
  ]);
});

test("keeps fast typing on screen while echoes are late but still coming", () => {
  expect(
    run(
      ...echoing,
      type("s", 0.4),
      type("x", 0.5),
      screen("$ ls", 2.9),
      wait(4),
      screen("$ lsx", 5.5),
    ),
  ).toEqual(["", "", "s", "sx", "x", "x", ""]);
});

test("follows the line when output above it moves it", () => {
  expect(run(...echoing, type("s", 0.4), screen("$ l", 0.5, 6), screen("$ ls", 0.7, 6))).toEqual([
    "",
    "",
    "s",
    "s",
    "",
  ]);
});

test("does not take a line that moved for one that was wrapped", () => {
  expect(
    run(type("a", 0), screen("$ a", 0.3), type("a", 0.4), type("b", 0.5), screen("$ a", 0.6, 6)),
  ).toEqual(["", "", "a", "ab", "ab"]);
});

test("starts over after another key moved the cursor", () => {
  expect(run(...echoing, other(0.4), type("s", 0.5))).toEqual(["", "", "", ""]);
  expect(run(...echoing, screen("$ ", 0.4), type("s", 0.5))).toEqual(["", "", "", ""]);
});

test("leaves the last column to the program, and goes on in the next row", () => {
  const long = "abcdefghijklmnop";
  expect(
    run(
      type(long, 0),
      screen(`$ ${long}`, 0.3),
      type("q", 0.4),
      type("r", 0.5),
      type("s", 0.6),
      screen(`$ ${long}q`, 0.7),
      screen("r", 0.9, 1),
      type("t", 1),
      screen("rs", 1.1, 1),
    ),
  ).toEqual(["", "", "q", "q", "q", "", "s", "st", "t"]);
});

test("follows a word that the program moves to an indented row", () => {
  expect(
    run(
      type("one two three", 0),
      screen("$ one two three", 0.3),
      type("f", 0.4),
      type("o", 0.5),
      type("u", 0.6),
      screen("  threefo", 0.8, 1),
      type("r", 0.9),
    ),
  ).toEqual(["", "", "f", "fo", "fou", "u", "ur"]);
});

test("does not take other text in another row for the typed line", () => {
  expect(run(...echoing, type("s", 0.4), screen("Tests", 0.6, 4), type("x", 0.7))).toEqual([
    "",
    "",
    "s",
    "",
    "",
  ]);
});

test("stays off when the echo is as fast as the drawing", () => {
  expect(run(type("l", 0), screen("$ l", 0.01), type("s", 0.4))).toEqual(["", "", ""]);
});

test("a frame can be held around whole output", () => {
  expect(framed("s", "\u001b[1mls\u001b[0m", "你好", "\u001b]0;title\u0007$ ", "\u001b(B")).toEqual(
    [true, true, true, true, true],
  );
});

test("nothing goes into an escape sequence or a character that is split between two chunks", () => {
  expect(framed("a\u001b", "[1", "mb", "c")).toEqual([false, false, false, true]);
  expect(framed("\u001b]0;ti", "tle", "\u001b", "\\", "c")).toEqual([
    false,
    false,
    false,
    false,
    true,
  ]);
  const character = Buffer.from("你");
  expect(framed(character.subarray(0, 1), character.subarray(1), "c")).toEqual([
    false,
    false,
    true,
  ]);
});

test("a program that holds the frame itself is left alone", () => {
  expect(framed("\u001b[?2026h", "a", "\u001b[?25;2026l", "b")).toEqual([
    false,
    false,
    false,
    true,
  ]);
  expect(framed("\u001b[?25h", "b")).toEqual([true, true]);
});
