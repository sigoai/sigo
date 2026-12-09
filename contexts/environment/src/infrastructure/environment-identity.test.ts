import { hostname } from "node:os";

import { expect, test } from "vitest";

import { environmentName } from "./environment-identity.ts";

const host = hostname().slice(0, 64) || "Sigo";

test("the computer name defaults to the hostname", () => {
  expect(environmentName({})).toBe(host);
});

test("SIGO_COMPUTER_NAME overrides the computer name (pnpm dev:desktop --agent names it after the worktree)", () => {
  expect(environmentName({ SIGO_COMPUTER_NAME: "feat-sigo-538" })).toBe("feat-sigo-538");
  expect(environmentName({ SIGO_COMPUTER_NAME: "  feat-sigo-538 \n" })).toBe("feat-sigo-538");
});

test("a blank or control-character SIGO_COMPUTER_NAME falls back to the hostname", () => {
  expect(environmentName({ SIGO_COMPUTER_NAME: "  " })).toBe(host);
  expect(environmentName({ SIGO_COMPUTER_NAME: "evil\u001b[31mname" })).toBe(host);
  expect(environmentName({ SIGO_COMPUTER_NAME: "two\nlines" })).toBe(host);
});

test("a long SIGO_COMPUTER_NAME is capped at 64 characters", () => {
  expect(environmentName({ SIGO_COMPUTER_NAME: "w".repeat(80) })).toBe("w".repeat(64));
});
