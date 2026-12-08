import { expect, it } from "vitest";

import { insertClipboardText } from "./terminal-draft-selection.ts";

it("以原生 UTF-16 选区替换文本并将光标移到插入内容后", () => {
  expect(insertClipboardText("甲🌱乙", { start: 1, end: 3 }, "中文")).toEqual({
    value: "甲中文乙",
    selection: { start: 3, end: 3 },
  });
});

it("在中间光标处插入，且收窄已超出草稿长度的选区", () => {
  expect(insertClipboardText("甲乙", { start: 1, end: 1 }, "中").value).toBe("甲中乙");
  expect(insertClipboardText("甲", { start: 4, end: 6 }, "乙").value).toBe("甲乙");
});
