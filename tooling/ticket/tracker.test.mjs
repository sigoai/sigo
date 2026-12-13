import assert from "node:assert/strict";

import { test } from "vitest";

import { createTracker, workspaceEnv } from "./tracker.mjs";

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

test("ticket comments pass explicit files and repository cwd through to Multica; dry-run does not upload", () => {
  const calls = [];
  const messages = [];
  const run = (...args) => calls.push(args);
  const options = {
    cwd: "/repo",
    attachments: [".scratch/ticket/SIGO-1/screen shot.png", ".scratch/ticket/SIGO-1/probe.txt"],
  };
  createTracker({ run }).addComment("SIGO-1", "Evidence", options);
  assert.deepEqual(calls, [
    [
      [
        "issue",
        "comment",
        "add",
        "SIGO-1",
        "--content-stdin",
        "--attachment",
        options.attachments[0],
        "--attachment",
        options.attachments[1],
      ],
      "Evidence",
      "/repo",
    ],
  ]);

  createTracker({ run, dryRun: true, log: (message) => messages.push(message) }).addComment(
    "SIGO-1",
    "Evidence",
    options,
  );
  assert.equal(calls.length, 1);
  assert.match(messages.join("\n"), /dry-run.*--attachment.*screen shot\.png/);
});
