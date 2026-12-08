import { expect, test } from "vitest";

import { resolveSpaceCore, spaceTargetCore } from "./space-target.ts";

// SIGO-195 review A2: sidebar group header, Cmd+K, and worktree entry share the target-core rule.
// Focused terminal core -> selected Space core -> first core on this Computer; focus/selection on other Computers is ignored.

const cores = [{ coreId: "local" }, { coreId: "machine" }];

test("焦点终端优先，其次是选中 Space，最后退回第一个 core", () => {
  expect(resolveSpaceCore({ cores, focusedCoreId: "machine", selectedCoreId: "local" })).toBe(
    "machine",
  );
  expect(resolveSpaceCore({ cores, selectedCoreId: "machine" })).toBe("machine");
  expect(resolveSpaceCore({ cores })).toBe("local");
});

test("焦点或选中项不属于这台电脑时忽略", () => {
  expect(resolveSpaceCore({ cores, focusedCoreId: "other" })).toBe("local");
  expect(resolveSpaceCore({ cores, focusedCoreId: "other", selectedCoreId: "machine" })).toBe(
    "machine",
  );
  expect(
    spaceTargetCore({ directory: undefined, focus: { environmentId: "a", coreId: "x" } }),
  ).toBe(undefined);
  expect(
    spaceTargetCore({
      directory: { environmentId: "env-a", cores },
      focus: { environmentId: "env-b", coreId: "machine" },
      selected: { environmentId: "env-b", coreId: "machine" },
    }),
  ).toBe("local");
});
