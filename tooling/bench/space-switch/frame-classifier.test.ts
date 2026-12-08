import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

import { classifyWorkbench } from "./frame-classifier.ts";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.png`, import.meta.url));
const area = { 终端色标: { x: 0, y: 0, width: 96, height: 42 } };

test("实拍中冻结层与实时层的色标只差一个单位，仍判为同一目标", () => {
  const classify = classifyWorkbench(fixture("old"), fixture("target"), area, []);
  expect(classify(fixture("old"))).toEqual({ 终端色标: "旧" });
  expect(classify(fixture("target"))).toEqual({ 终端色标: "目标" });
  expect(classify(fixture("live"))).toEqual({ 终端色标: "目标" });
  expect(classify(fixture("mixed"))).toEqual({ 终端色标: "缺失" });
});

test("两代模板都落在同一容差内时拒绝使用", () => {
  expect(() => classifyWorkbench(fixture("target"), fixture("live"), area, [])).toThrow(
    "探针色标的容差重叠",
  );
});
