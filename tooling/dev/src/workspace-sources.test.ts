import { join } from "node:path";

import { expect, test } from "vitest";

import { readWorkspacePackages, repositoryRoot, workspaceSource } from "./workspace-sources.ts";

const packages = readWorkspacePackages();

test("maps @sigo/* conditional source exports back to worktree source files", () => {
  expect(workspaceSource(packages, "@sigo/access/server")).toBe(
    join(repositoryRoot, "contexts/access/src/server.ts"),
  );
  expect(workspaceSource(packages, "@sigo/environment/server")).toBe(
    join(repositoryRoot, "contexts/environment/src/server.ts"),
  );
  expect(workspaceSource(packages, "@sigo/design-tokens")).toBe(
    join(repositoryRoot, "packages/design-tokens/src/index.ts"),
  );
  expect(workspaceSource(packages, "@sigo/terminal-view/testing")).toBe(
    join(repositoryRoot, "packages/terminal-view/src/test-terminal/index.ts"),
  );
});

test("falls back to normal resolution for non-source assets, undeclared, and external imports", () => {
  expect(workspaceSource(packages, "@sigo/web/assets")).toBeUndefined();
  expect(workspaceSource(packages, "@sigo/design-tokens/theme.css")).toBeUndefined();
  expect(workspaceSource(packages, "@sigo/terminal-vt/ghostty-vt.wasm")).toBeUndefined();
  expect(workspaceSource(packages, "@sigo/access/src/server.ts")).toBeUndefined();
  expect(workspaceSource(packages, "zod")).toBeUndefined();
});
