import { afterEach, describe, expect, it, vi } from "vitest";

import { projectGoalError, projectGoalSentences } from "./contract.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("loads and counts sentences on an engine without Intl.Segmenter, as Hermes is", async () => {
  vi.resetModules();
  vi.stubGlobal("Intl", { ...Intl, DateTimeFormat: Intl.DateTimeFormat, Segmenter: undefined });
  const contract = await import("./contract.ts");
  expect(contract.projectGoalError("Shops get paid. Buyers get refunds.")).toBeUndefined();
  expect(contract.projectGoalError("Shops get paid. Buyers get refunds. Bills export.")).toBe(
    "Keep the goal to two sentences.",
  );
});

describe("the sentences of a Project goal", () => {
  // The expected splits are what `Intl.Segmenter("en", { granularity: "sentence" })` of ICU 78 returned, which was the
  // rule before, so a goal that was accepted stays accepted.
  it.each<[string, string[]]>([
    ["", []],
    ["Pay on mobile", ["Pay on mobile"]],
    ["Hi! Ok? Yes", ["Hi! ", "Ok? ", "Yes"]],
    ["What?! No.", ["What?! ", "No."]],
    ["Use v1.2 now. Go.", ["Use v1.2 now. ", "Go."]],
    ["Cards, e.g. debit cards, work.", ["Cards, e.g. debit cards, work."]],
    ["Dr. Smith pays.", ["Dr. ", "Smith pays."]],
    ["A.B.C.", ["A.B.C."]],
    ["3. item. 4. item", ["3. item. ", "4. item"]],
    ["Wait... what. Ok.", ["Wait... what. ", "Ok."]],
    ['He said "Go." Then left.', ['He said "Go." ', "Then left."]],
    ["Done. (Really.) Ok.", ["Done. ", "(Really.) ", "Ok."]],
    ["Really?yes!no", ["Really?", "yes!", "no"]],
    ["One\nTwo\r\nThree", ["One\n", "Two\r\n", "Three"]],
    ["商户能收款。客户能退款。账单能导出。", ["商户能收款。", "客户能退款。", "账单能导出。"]],
    ["能付款！“好。”走", ["能付款！“", "好。”", "走"]],
    ["हाँ। ना।", ["हाँ। ", "ना।"]],
  ])("splits %j", (goal, sentences) => {
    expect(projectGoalSentences(goal)).toEqual(sentences);
  });

  it("accepts two sentences and refuses a third", () => {
    expect(projectGoalError("商户能收款。客户能退款。")).toBeUndefined();
    expect(projectGoalError("商户能收款。客户能退款。账单能导出。")).toBe(
      "Keep the goal to two sentences.",
    );
  });
});
