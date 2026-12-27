import { join, resolve } from "node:path";

import { expect, test } from "vitest";

import { artifactsUsedBy, selectedSpecs } from "./artifact-selection.ts";

const root = resolve(import.meta.dirname, "../..");
const spec = (name) => join(root, "tooling/tests", name);
const specs = [spec("web-shell.spec.ts"), spec("workspaces.spec.ts")];

test("the command line selects specs by path and ignores option values", () => {
  expect(selectedSpecs(["--project=web"], specs)).toEqual(specs);
  expect(selectedSpecs(["--project", "web", "-g", "shell"], specs)).toEqual(specs);
  expect(selectedSpecs(["tooling/tests/workspaces.spec.ts:12"], specs)).toEqual([specs[1]]);
  expect(selectedSpecs(["--headed", "web-shell", "--workers", "1"], specs)).toEqual([specs[0]]);
});

test("a spec needs the artifacts that its fixtures read, and no others", () => {
  const used = (name) => [...artifactsUsedBy(root, [spec(name)])].toSorted();
  expect(used("workspace-task-scroll.spec.ts")).toEqual(["sigo", "web", "workers"]);
  // Service and Web only: no Rust binary.
  expect(used("workspace-documents-tree.spec.ts")).toEqual(["web", "workers"]);
  expect(used("workspace-environment/environment.ts")).toEqual(["web", "workers"]);
  expect(used("cli-workbench.spec.ts")).toEqual(["sigo"]);
  expect(used("gallery.spec.ts")).toEqual([]);
});
