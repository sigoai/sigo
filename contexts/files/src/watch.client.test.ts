import { describe, expect, test } from "vitest";

import { createFilesTreeModel } from "./client.ts";
import type { FilesRootInfo } from "./contract.ts";

const ROOT_A: FilesRootInfo = {
  handle: "root-a",
  name: "repo-a",
  kind: "git",
  branch: "main",
  isRemoteMachine: false,
  revision: 1,
};

describe("FilesTreeModel watch helpers", () => {
  test("getAffectedLoadedDirs selects only loaded directories and resolves compacted single-child chains", () => {
    const model = createFilesTreeModel();
    model.setFocusedRoot("env:root-a", ROOT_A);
    model.setDirLoaded(
      "env:root-a",
      "",
      [
        { name: "apps/web/src", path: "apps/web/src", kind: "dir", chain: ["apps", "web", "src"] },
        { name: "docs", path: "docs", kind: "dir" },
        { name: "README.md", path: "README.md", kind: "file" },
      ],
      false,
    );
    model.setDirLoaded(
      "env:root-a",
      "apps/web/src",
      [{ name: "index.ts", path: "apps/web/src/index.ts", kind: "file" }],
      false,
    );
    // Note: "docs" is NOT loaded!

    // Unloaded directory "docs" must NOT be returned.
    expect(model.getAffectedLoadedDirs("env:root-a", ["docs", "docs/nested"])).toEqual([]);

    // Direct match on loaded "apps/web/src".
    expect(model.getAffectedLoadedDirs("env:root-a", ["apps/web/src"])).toEqual(["apps/web/src"]);

    // Intermediate segment "apps/web" of compacted chain "apps/web/src" invalidates its parent "".
    expect(model.getAffectedLoadedDirs("env:root-a", ["apps/web"])).toEqual([""]);

    // Overflow refreshes all loaded dirs only (not unloaded "docs").
    expect(model.getAffectedLoadedDirs("env:root-a", [], true)).toEqual(["", "apps/web/src"]);

    // updateRootBranch updates activeRoot.branch cleanly.
    model.updateRootBranch("env:root-a", "feat/live");
    expect(model.getSnapshot().activeRoot?.branch).toBe("feat/live");

    // evictDir removes stale directory state.
    model.evictDir("env:root-a", "apps/web/src");
    expect(model.getDirState("env:root-a", "apps/web/src")).toBeUndefined();
  });
});
