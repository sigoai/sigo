import { expect, test } from "vitest";

import { codingPlanModelId, codingPlanTarget, modelSlotTargetSchema } from "./contract.ts";

test("a Bot model target carries an optional thinking level that is one plain word (decision 0137)", () => {
  const target = codingPlanTarget("codex");
  expect(target.modelId).toBe("default");
  expect(modelSlotTargetSchema.safeParse(target).success).toBe(true);
  expect(modelSlotTargetSchema.parse({ ...target, effort: "xhigh" })).toEqual({
    ...target,
    effort: "xhigh",
  });
  // The level becomes a launch flag value, so anything but a short word is refused.
  for (const effort of ["", "high --yolo", '"x"', "a".repeat(33)]) {
    expect(modelSlotTargetSchema.safeParse({ ...target, effort }).success).toBe(false);
  }
});

test("old coding plan placeholder model IDs read as Default", () => {
  for (const modelId of ["claude-sonnet-4-5", "gpt-5-codex", "antigravity-pro"]) {
    expect(codingPlanModelId({ modelId })).toBe("default");
  }
  expect(codingPlanModelId({ modelId: "opus" })).toBe("opus");
});
