import { describe, expect, test } from "vitest";

import { encodeTerminalMessage } from "./terminal-message-encoder.ts";

// Expected bytes are written out by hand from the rules in decision 0129 section 3:
// bracketed paste start ESC[200~, end ESC[201~, Enter is CR outside the brackets.

const utf8 = new TextEncoder();
const text = new TextDecoder();
const bytes = (value: string) => utf8.encode(value);
const joined = (chunks: readonly Uint8Array[]) =>
  chunks.map((chunk) => text.decode(chunk)).join("");

describe("encodeTerminalMessage: modes", () => {
  test("a single-line draft is the text plus Enter, with or without bracketed paste", () => {
    expect(encodeTerminalMessage("ls -la", { bracketedPaste: false, enter: true })).toEqual([
      bytes("ls -la\r"),
    ]);
    expect(encodeTerminalMessage("ls -la", { bracketedPaste: true, enter: true })).toEqual([
      bytes("ls -la\r"),
    ]);
  });

  test("a multi-line draft is one bracketed paste with Enter after the closing bracket", () => {
    expect(
      encodeTerminalMessage("fix the bug\nthen run tests", { bracketedPaste: true, enter: true }),
    ).toEqual([bytes("\x1b[200~fix the bug\rthen run tests\x1b[201~\r")]);
  });

  test("without bracketed paste, newlines (LF and CRLF) become carriage returns", () => {
    expect(
      encodeTerminalMessage("中文\r\n第二行\n三", { bracketedPaste: false, enter: true }),
    ).toEqual([bytes("中文\r第二行\r三\r")]);
  });

  test("without Enter, nothing follows the text or the closing bracket", () => {
    expect(encodeTerminalMessage("git commit -m", { bracketedPaste: true, enter: false })).toEqual([
      bytes("git commit -m"),
    ]);
    expect(encodeTerminalMessage("a\nb", { bracketedPaste: true, enter: false })).toEqual([
      bytes("\x1b[200~a\rb\x1b[201~"),
    ]);
    expect(encodeTerminalMessage("a\nb", { bracketedPaste: false, enter: false })).toEqual([
      bytes("a\rb"),
    ]);
  });

  test("an empty draft encodes to nothing", () => {
    expect(encodeTerminalMessage("", { bracketedPaste: true, enter: true })).toEqual([]);
  });

  test("paste bracket sequences inside the draft are removed so the paste cannot be closed early", () => {
    expect(
      encodeTerminalMessage("a\x1b[201~\nrm -rf x\x1b[200~", { bracketedPaste: true, enter: true }),
    ).toEqual([bytes("\x1b[200~a\rrm -rf x\x1b[201~\r")]);
    // Removing one marker must not leave a marker formed from its neighbors.
    expect(
      encodeTerminalMessage("x\x1b[20\x1b[201~1~\ny", { bracketedPaste: true, enter: false }),
    ).toEqual([bytes("\x1b[200~x\ry\x1b[201~")]);
    expect(encodeTerminalMessage("\x1b[201~", { bracketedPaste: true, enter: true })).toEqual([]);
  });
});

describe("encodeTerminalMessage: chunking", () => {
  test("a message exactly at the chunk limit stays one chunk; one byte more makes two", () => {
    // "\x1b[200~" (6) + 8 + "\r" (1) + 3 + "\x1b[201~" (6) + "\r" (1) = 25 bytes.
    const draft = "abcdefgh\nxyz";
    expect(
      encodeTerminalMessage(draft, { bracketedPaste: true, enter: true, maxChunkBytes: 25 }),
    ).toEqual([bytes("\x1b[200~abcdefgh\rxyz\x1b[201~\r")]);
    expect(
      encodeTerminalMessage(draft, { bracketedPaste: true, enter: true, maxChunkBytes: 24 }),
    ).toEqual([bytes("\x1b[200~abcdefgh\rxyz\x1b[201~"), bytes("\r")]);
  });

  test("chunks never split a paste bracket", () => {
    const chunks = encodeTerminalMessage("ab\ncd", {
      bracketedPaste: true,
      enter: true,
      maxChunkBytes: 8,
    });
    expect(chunks).toEqual([bytes("\x1b[200~ab"), bytes("\rcd"), bytes("\x1b[201~\r")]);
  });

  test("chunks never split CJK characters or emoji", () => {
    // Each CJK character is 3 bytes; the emoji is 4 bytes. A 7-byte limit would cut the third character in half.
    const chunks = encodeTerminalMessage("中文字\n😀x", {
      bracketedPaste: false,
      enter: true,
      maxChunkBytes: 7,
    });
    expect(chunks).toEqual([bytes("中文"), bytes("字\r"), bytes("😀x\r")]);
    for (const chunk of chunks) {
      expect(chunk.byteLength).toBeLessThanOrEqual(7);
      expect(() => new TextDecoder("utf-8", { fatal: true }).decode(chunk)).not.toThrow();
    }
  });

  test("a long multi-line draft becomes one paste across many chunks", () => {
    const draft = Array.from({ length: 400 }, (_, index) => `line ${index} 你好 🚀`).join("\n");
    const chunks = encodeTerminalMessage(draft, {
      bracketedPaste: true,
      enter: true,
      maxChunkBytes: 1024,
    });
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) expect(chunk.byteLength).toBeLessThanOrEqual(1024);
    const all = joined(chunks);
    expect(all.startsWith("\x1b[200~line 0 你好 🚀\rline 1")).toBe(true);
    expect(all.endsWith("line 399 你好 🚀\x1b[201~\r")).toBe(true);
    expect(all.split("\x1b[200~")).toHaveLength(2);
    expect(all.split("\x1b[201~")).toHaveLength(2);
  });

  test("defaults to the transport record limit", () => {
    const chunks = encodeTerminalMessage("a".repeat(64 * 1024), {
      bracketedPaste: false,
      enter: true,
    });
    expect(chunks.map((chunk) => chunk.byteLength)).toEqual([64 * 1024, 1]);
  });
});
