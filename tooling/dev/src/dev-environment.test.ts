import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import { DEV_USAGE, DevUsageError, parseDevArguments } from "./arguments.ts";
import { hostDaemonChildEnvironment, readEnvLocal, withoutToken } from "./dev-environment.ts";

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

test.each([
  ["--login", "pat"],
  ["--no-login", "none"],
])("%s selects a Desktop login mode and works with --dev-core", (flag, login) => {
  expect(parseDevArguments(["--dev-core", flag])).toMatchObject({
    core: { kind: "shared" },
    desktop: true,
    open: false,
    agent: false,
    login,
  });
});

test.each([
  ["--login", "--no-login"],
  ["--no-login", "--login"],
  ["--agent", "--login"],
  ["--no-login", "--agent"],
])("rejects conflicting login flags %s and %s", (first, second) => {
  expect(() => parseDevArguments([first, second])).toThrow(DevUsageError);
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

test("the Host daemon names a Development environment itself, whatever the shell exports", () => {
  const env = { SIGO_TOKEN: "secret", PATH: "/bin", SIGO_COMPUTER_NAME: "inherited" };
  expect(hostDaemonChildEnvironment(env)).toEqual({ PATH: "/bin" });
  // The parent's environment is never modified.
  expect(env).toMatchObject({ SIGO_TOKEN: "secret", SIGO_COMPUTER_NAME: "inherited" });
});
