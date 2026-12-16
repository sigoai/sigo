import { describe, expect, it } from "vitest";

import resolutionFixture from "../../fixtures/resolve-task-labels.json";
import similarityFixture from "../../fixtures/similar-task-label-names.json";
import {
  areTaskLabelNamesSimilar,
  resolveTaskLabels,
  taskLabelNameKey,
  type TaskLabelGroupRow,
} from "../contract.ts";

describe("Task labels", () => {
  it("resolves stored references through aliases, deduplicates, and sorts visible labels", () => {
    const labels = new Map(resolutionFixture.labels.map((label) => [label.id, label]));
    const groups = new Map(
      resolutionFixture.groups.map(({ id, nameKey, selection }) => [
        id,
        { nameKey, selection: selection === "one" ? "one" : "many" } satisfies Pick<
          TaskLabelGroupRow,
          "nameKey" | "selection"
        >,
      ]),
    );
    for (const { labelIds, resolvedIds } of resolutionFixture.cases) {
      expect(resolveTaskLabels(labelIds, labels, groups).map(({ id }) => id)).toEqual(resolvedIds);
    }
  });

  it.each(similarityFixture)(
    "compares similar names $left and $right",
    ({ left, right, similar }) => {
      expect(areTaskLabelNamesSimilar(left, right)).toBe(similar);
      expect(areTaskLabelNamesSimilar(right, left)).toBe(similar);
    },
  );

  it("folds Unicode names and normalizes compatibility characters and whitespace", () => {
    expect(taskLabelNameKey("  Ｂｕｇ　 Straße  ")).toBe("bug strasse");
    expect(taskLabelNameKey("ΟΣ")).toBe(taskLabelNameKey("ος"));
    expect(taskLabelNameKey("ı")).toBe("ı");
    expect(taskLabelNameKey("ꭰ")).toBe("Ꭰ");
  });
});
