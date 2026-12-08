import type { TerminalDirectory } from "@sigo/terminals/contract";
import { describe, expect, test } from "vitest";

import { defaultSpaceSelection, resolveSpaceSelection } from "./space-selection.ts";

// Space selection in URL is resolved against directory and layout: expected values follow SIGO-123 review rules (when invalid, both sidebar and main area fall back to the first Space).

const directory = {
  environmentId: "env",
  name: "这台电脑",
  cores: [{ coreId: "core-a" }, { coreId: "core-b" }],
} as unknown as TerminalDirectory;

const beta = { coreId: "core-b", spaceId: "sp-beta" };

describe("defaultSpaceSelection", () => {
  test("默认 Space 取第一个 core 在归组后顺序里的第一行", () => {
    // Grouping moves linked worktree Spaces after the main checkout Space: default must be the first sidebar row, not the first in raw document order.
    expect(
      defaultSpaceSelection(
        [
          { coreId: "core-a", spaceId: "sp-main" },
          { coreId: "core-a", spaceId: "sp-worktree" },
          { coreId: "core-b", spaceId: "sp-beta" },
        ],
        "core-a",
      ),
    ).toEqual({ coreId: "core-a", spaceId: "sp-main" });
    expect(
      defaultSpaceSelection([{ coreId: "core-b", spaceId: "sp-beta" }], "core-a"),
    ).toBeUndefined();
    expect(defaultSpaceSelection([], undefined)).toBeUndefined();
  });
});

describe("resolveSpaceSelection", () => {
  test("没选空间时没有选中，也不算无效", () => {
    expect(resolveSpaceSelection(undefined, directory, ["sp-beta"])).toEqual({
      space: undefined,
      invalid: false,
    });
  });

  test("目录或布局还没读到时保留地址里的选择", () => {
    expect(resolveSpaceSelection(beta, undefined, undefined)).toEqual({
      space: beta,
      invalid: false,
    });
    expect(resolveSpaceSelection(beta, directory, undefined)).toEqual({
      space: beta,
      invalid: false,
    });
  });

  test("core 和空间都在：就是这个空间", () => {
    expect(resolveSpaceSelection(beta, directory, ["sp-alpha", "sp-beta"])).toEqual({
      space: beta,
      invalid: false,
    });
  });

  test("core 不在这台电脑的目录里：无效，按没选处理", () => {
    expect(
      resolveSpaceSelection({ coreId: "core-gone", spaceId: "sp-beta" }, directory, undefined),
    ).toEqual({ space: undefined, invalid: true });
  });

  test("空间不在那个 core 的布局里：无效，按没选处理", () => {
    expect(resolveSpaceSelection(beta, directory, ["sp-alpha"])).toEqual({
      space: undefined,
      invalid: true,
    });
  });
});
