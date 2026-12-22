import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import { createDevInstanceStateDirectory, devStateDirectory } from "./dev-environment.ts";

let root: string | undefined;
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

test("isolated instances receive distinct owner-only state directories", () => {
  root = mkdtempSync(join(tmpdir(), "sigo-dev-instance-"));
  const first = createDevInstanceStateDirectory(root, "default");
  const second = createDevInstanceStateDirectory(root, "default");

  expect(first).not.toBe(second);
  expect(first).toContain(join(".scratch", "dev", "instances"));
  expect(second).toContain(join(".scratch", "dev", "instances"));
  expect(first).not.toBe(devStateDirectory(root, "default"));
  expect(statSync(first).mode & 0o777).toBe(0o700);
  expect(statSync(second).mode & 0o777).toBe(0o700);
});

test("instance directory labels are path-safe", () => {
  root = mkdtempSync(join(tmpdir(), "sigo-dev-instance-"));
  const directory = createDevInstanceStateDirectory(root, "../escape/label");
  expect(directory.startsWith(join(root, ".scratch", "dev", "instances") + "/")).toBe(true);
  expect(directory).not.toContain("..");
});
