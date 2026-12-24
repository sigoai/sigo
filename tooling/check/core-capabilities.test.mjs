import { existsSync, readFileSync } from "node:fs";

import { describe, expect, test } from "vitest";

import {
  CLIENTS,
  CORE_CAPABILITIES,
  findCapabilityProblems,
  runsTest,
} from "./core-capabilities.mjs";

const read = (file) => (existsSync(file) ? readFileSync(file, "utf8") : undefined);
const cells = Object.entries(CORE_CAPABILITIES).flatMap(([capability, clients]) =>
  CLIENTS.map((client) => ({ capability, client, tests: clients[client] })),
);

test("every core capability has running tests on every client", () => {
  expect(findCapabilityProblems()).toEqual([]);
});

describe.each(cells)("$client, $capability", ({ capability, client, tests }) => {
  const at = `${client}, "${capability}"`;

  test("removing the mapping fails, and names the client and the capability", () => {
    const capabilities = {
      ...CORE_CAPABILITIES,
      [capability]: { ...CORE_CAPABILITIES[capability], [client]: [] },
    };
    expect(findCapabilityProblems({ capabilities })).toContain(`${at}: no test is named.`);
  });

  test("removing any of its tests fails, and names the client and the capability", () => {
    for (const { file, title } of tests) {
      const without = (name) =>
        name === file ? read(name)?.replaceAll(title, "another test") : read(name);
      expect(findCapabilityProblems({ read: without })).toContain(
        `${at}: ${file} does not run a test named "${title}".`,
      );
      const deleted = (name) => (name === file ? undefined : read(name));
      expect(findCapabilityProblems({ read: deleted })).toContain(`${at}: ${file} does not exist.`);
    }
  });
});

test("a test that is skipped, commented out or only mentioned does not count", () => {
  expect(runsTest('test("types", () => {});', "types")).toBe(true);
  expect(runsTest('  test(\n    "types",\n    async () => {},\n  );', "types")).toBe(true);
  for (const source of [
    'test.skip("types", () => {});',
    'test.fixme("types", () => {});',
    '// test("types", () => {});',
    'const title = "types";',
    'test("types more", () => {});',
    'test.describe.skip("all", () => {\n  test("types", () => {});\n});',
  ])
    expect({ source, counts: runsTest(source, "types") }).toEqual({ source, counts: false });
});
