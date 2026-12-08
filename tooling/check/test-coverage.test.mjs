import assert from "node:assert/strict";

import { test } from "vitest";

import { auditDiscoveryParity, auditTestCoverage } from "./test-coverage.mjs";

function fixture() {
  return {
    files: ["packages/example/src/sample.test.ts", "tooling/check/root.test.mjs"],
    projects: [
      {
        taskId: "@sigo/example#test",
        name: "example",
        files: ["packages/example/src/sample.test.ts"],
      },
      { taskId: "//#test:tooling", name: "tooling", files: ["tooling/check/root.test.mjs"] },
    ],
    tasks: [
      {
        taskId: "@sigo/example#test",
        directory: "packages/example",
        command: "vitest run",
        inputs: { "src/sample.test.ts": "hash" },
      },
      {
        taskId: "//#test:tooling",
        directory: "",
        command: "vitest run --project tooling",
        inputs: { "tooling/check/root.test.mjs": "hash" },
      },
    ],
  };
}

test("accepts a project and a hashed execution owner for each unit file", () => {
  assert.deepEqual(auditTestCoverage(fixture()), []);
});

test("reports an undiscovered file and a discovered file absent from its owner's inputs", () => {
  const input = fixture();
  input.files.push("packages/example/forgotten.test.ts");
  delete input.tasks[0].inputs["src/sample.test.ts"];
  assert.deepEqual(auditTestCoverage(input), [
    "packages/example/src/sample.test.ts: missing from @sigo/example#test inputs",
    "packages/example/forgotten.test.ts: expected one execution owner, found 0",
  ]);
});

test("rejects two execution owners even when both tasks hash the file", () => {
  const input = fixture();
  const file = input.files[0];
  input.projects[1].files.push(file);
  input.tasks[1].inputs[file] = "hash";
  assert.deepEqual(auditTestCoverage(input), [
    "packages/example/src/sample.test.ts: expected one execution owner, found 2",
  ]);
});

test("reports a configured project with no executable Turbo task", () => {
  const input = fixture();
  input.projects.push({ taskId: "@sigo/empty#test", name: "empty", files: [] });
  input.tasks.push({ taskId: "@sigo/empty#test", command: "<NONEXISTENT>" });
  assert.deepEqual(auditTestCoverage(input), [
    "empty: missing executable Turbo task @sigo/empty#test",
  ]);
});

test("reports an executable Turbo test task without a configured project", () => {
  const input = fixture();
  input.tasks.push({ taskId: "@sigo/stray#test", command: "vitest run" });
  assert.deepEqual(auditTestCoverage(input), ["@sigo/stray#test: missing Vitest project"]);
});

test("allows repository-wide hash inputs to overlap package test inputs", () => {
  const input = fixture();
  input.tasks[1].inputs[input.files[0]] = "hash";
  assert.deepEqual(auditTestCoverage(input), []);
});

test("reports test files collected by only one Vitest entry point", () => {
  const root = [
    {
      name: "example (chromium)",
      files: ["packages/example/src/sample.test.ts", "packages/example/src/root-only.test.ts"],
    },
    { name: "example (webkit)", files: ["packages/example/src/sample.test.ts"] },
  ];
  const execution = [
    { name: "example (chromium)", files: ["packages/example/src/sample.test.ts"] },
    {
      name: "example (webkit)",
      files: ["packages/example/src/sample.test.ts", "packages/example/src/package-only.test.ts"],
    },
  ];
  assert.deepEqual(auditDiscoveryParity("@sigo/example#test", root, execution), [
    "@sigo/example#test (example (chromium)): root only: packages/example/src/root-only.test.ts",
    "@sigo/example#test (example (webkit)): task only: packages/example/src/package-only.test.ts",
  ]);
});
