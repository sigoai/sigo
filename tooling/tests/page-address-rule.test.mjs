import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { expect, test } from "vitest";

import { FORMER_ADDRESS_FILES, formerAddressLines } from "../page-address-rule.mjs";

const root = resolve(import.meta.dirname, "../..");
const sources = execFileSync(
  "git",
  ["ls-files", "--cached", "--others", "--exclude-standard", "--"].concat(
    ["ts", "tsx", "mjs", "js", "rs", "json", "html", "sh", "swift", "kt", "yml"].map(
      (extension) => `*.${extension}`,
    ),
    ":!docs",
  ),
  { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
)
  .split("\n")
  .filter((path) => path && existsSync(resolve(root, path)));
const found = (path) => formerAddressLines(readFileSync(resolve(root, path), "utf8"));

test.each([
  "/?workspaces=ws-1",
  "/?workspaces=ws-1&task=PAY-1",
  "https://sigo.sh/?service=x&explainers=list",
  "/?bot=iris&env=env-1",
  "/computers/env-1?core=c&space=s",
  "toHaveURL(/task=PAY-1/)",
  'new RegExp("document=" + slug)',
  "/computers/env-test?space=s1",
  "/?connector=conn-1&env=e-1",
  "/?project=a-1",
  "new URLSearchParams({ service, workspaces: id })",
  'params.set("explainers", id)',
  'url.searchParams.set("workspaces", id)',
  'url.searchParams.set(\n  "document",\n  reference)',
  'url.query_pairs_mut().append_pair("task", key)',
])("finds the former address %s", (source) => {
  expect(formerAddressLines(source)).not.toEqual([]);
});

test.each([
  "/edgex/tasks/EDG-1?comment=c-1",
  "/computers/env-1/bots/iris?task=task_1&message=12",
  "/computers/env-1/spaces/core/space?tab=t-1",
  "/edgex/tasks?workspaceSettings=lark",
  "/v1/lark/verify?workspaceId=ws-1",
  '<Switcher workspaces={list} project="a" />',
])("accepts %s", (source) => {
  expect(formerAddressLines(source)).toEqual([]);
});

test("no code or test names a page with a query (ADR-0136)", () => {
  expect(sources.length).toBeGreaterThan(1_000);
  expect(
    sources
      .filter((path) => !FORMER_ADDRESS_FILES.has(path))
      .flatMap((path) => found(path).map((line) => `${path}:${line}`)),
  ).toEqual([]);
});

test("every exception still holds a former address", () => {
  expect([...FORMER_ADDRESS_FILES.keys()].filter((path) => found(path).length === 0)).toEqual([]);
});
