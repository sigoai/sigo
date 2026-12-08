import assert from "node:assert/strict";

import { test } from "vitest";

import { workspaceEnv } from "./tracker.mjs";

const WORKSPACES = [
  { id: "ws-sigla", slug: "sigla" },
  { id: "ws-sigo", slug: "sigo" },
];

test("workspaceEnv resolves slug sigo when MULTICA_WORKSPACE_ID is unset", () => {
  assert.equal(workspaceEnv({ PATH: "/bin" }, () => WORKSPACES).MULTICA_WORKSPACE_ID, "ws-sigo");
});

test("workspaceEnv preserves an existing MULTICA_WORKSPACE_ID without listing workspaces", () => {
  const env = { MULTICA_WORKSPACE_ID: "ws-other" };
  assert.equal(
    workspaceEnv(env, () => assert.fail("should not list workspaces")),
    env,
  );
});

test("workspaceEnv throws a clear English error when slug sigo is missing", () => {
  assert.throws(
    () => workspaceEnv({}, () => [WORKSPACES[0]]),
    /No multica workspace found with slug "sigo"/,
  );
});
