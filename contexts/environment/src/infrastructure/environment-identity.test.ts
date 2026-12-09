import { hostname } from "node:os";

import { afterEach, expect, test, vi } from "vitest";

import { environmentName } from "./environment-identity.ts";

afterEach(() => vi.unstubAllEnvs());

test("the computer name defaults to the hostname", () => {
  vi.stubEnv("SIGO_COMPUTER_NAME", undefined);
  expect(environmentName()).toBe(hostname().slice(0, 64) || "Sigo");
});

test("SIGO_COMPUTER_NAME overrides the computer name (pnpm dev:desktop --agent names it after the worktree)", () => {
  vi.stubEnv("SIGO_COMPUTER_NAME", "feat-sigo-538");
  expect(environmentName()).toBe("feat-sigo-538");
  vi.stubEnv("SIGO_COMPUTER_NAME", "  ");
  expect(environmentName()).toBe(hostname().slice(0, 64) || "Sigo");
});
