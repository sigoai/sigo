// @vitest-environment node

import { describe, expect, test } from "vitest";

import {
  diffInsertedChunk,
  isEditAcceptable,
  isInsertedChunkAcceptable,
  sanitizeNumberInput,
} from "./number-input.ts";

describe("number-input", () => {
  test("sanitizeNumberInput 只留合法编辑态", () => {
    expect(sanitizeNumberInput("12abc")).toBe("12");
    expect(sanitizeNumberInput("1.2.3")).toBe("1.23");
    expect(sanitizeNumberInput("00.5", { parse: "strict-decimal" })).toBe("0.5");
    expect(sanitizeNumberInput("1.5", { allowDecimal: false })).toBe("15");
    expect(sanitizeNumberInput("1.123456789", { maxDecimals: 4 })).toBe("1.1234");
  });

  test("插入块整块闸拒收混入字符", () => {
    expect(isInsertedChunkAcceptable("1,000")).toBe(true);
    expect(isInsertedChunkAcceptable("0.5abc")).toBe(false);
    expect(isInsertedChunkAcceptable("-5", { allowNegative: true })).toBe(true);
    expect(isInsertedChunkAcceptable("1.5", { allowDecimal: false })).toBe(false);
  });

  test("diffInsertedChunk 还原插入片段", () => {
    expect(diffInsertedChunk("", "0.5abc")).toBe("0.5abc");
    expect(diffInsertedChunk("1.5", "1.25")).toBe("2");
    expect(diffInsertedChunk("123", "13")).toBe("");
  });

  test("单字符键入放行，多字符粘贴整块校验", () => {
    expect(isEditAcceptable("", "1")).toBe(true);
    expect(isEditAcceptable("", "12abc")).toBe(false);
    expect(isEditAcceptable("", "1,000", {}, { inputType: "insertFromPaste", data: null })).toBe(
      true,
    );
  });
});
