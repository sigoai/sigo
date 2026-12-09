import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import { DEV_USAGE, DevUsageError, parseDevArguments } from "./arguments.ts";
import { readEnvLocal, withoutToken } from "./dev-environment.ts";

let root: string | undefined;
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

test("--agent implies the desktop window without opening a browser", () => {
  expect(parseDevArguments(["--desktop", "--no-open", "--agent"])).toMatchObject({
    agent: true,
    desktop: true,
    open: false,
  });
  expect(parseDevArguments(["--agent"])).toMatchObject({ agent: true, desktop: true, open: false });
  expect(parseDevArguments([])).toMatchObject({ agent: false });
  expect(DEV_USAGE).toContain("--agent");
  expect(() => parseDevArguments(["--agents"])).toThrow(DevUsageError);
});

test(".env.local values load under the shell environment, which wins", () => {
  root = mkdtempSync(join(tmpdir(), "sigo-dev-env-"));
  writeFileSync(
    join(root, ".env.local"),
    "# agent credentials\nSIGO_TOKEN=from-file\nSIGO_SERVICE_ORIGIN=http://127.0.0.1:8787\n",
  );
  expect(readEnvLocal(root, { SIGO_SERVICE_ORIGIN: "https://shell.example" })).toEqual({
    SIGO_TOKEN: "from-file",
    SIGO_SERVICE_ORIGIN: "https://shell.example",
  });
});

test("a missing .env.local loads nothing", () => {
  root = mkdtempSync(join(tmpdir(), "sigo-dev-env-"));
  expect(readEnvLocal(root, { PATH: "/bin" })).toEqual({ PATH: "/bin" });
});

test("child process environments drop SIGO_TOKEN", () => {
  expect(withoutToken({ SIGO_TOKEN: "secret", PATH: "/bin" })).toEqual({ PATH: "/bin" });
});
