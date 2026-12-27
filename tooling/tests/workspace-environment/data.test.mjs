import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { prepareWorkspaceData } from "./data.ts";

let root;
let directory;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-workspace-data-"));
  directory = join(root, "data");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const writeRow = async (draft) => writeFileSync(join(draft, "row"), "demo");

test("new data appears only after everything is written", async () => {
  const result = await prepareWorkspaceData(directory, "demo", async (draft) => {
    await writeRow(draft);
    expect(readdirSync(root)).toEqual(["data.draft"]);
  });
  expect(result).toEqual({ state: "created", data: "demo" });
  expect(readdirSync(root)).toEqual(["data"]);
  expect(readFileSync(join(directory, "row"), "utf8")).toBe("demo");
});

test("empty data is written once too, so a later start does not add the demo", async () => {
  const write = vi.fn(writeRow);
  expect(await prepareWorkspaceData(directory, "empty", write)).toEqual({
    state: "created",
    data: "empty",
  });
  expect(await prepareWorkspaceData(directory, "demo", write)).toEqual({ state: "kept" });
  expect(write).not.toHaveBeenCalled();
});

test("existing data is kept, whatever it holds", async () => {
  mkdirSync(directory);
  const write = vi.fn(writeRow);
  expect(await prepareWorkspaceData(directory, "demo", write)).toEqual({ state: "kept" });
  expect(write).not.toHaveBeenCalled();
  expect(readdirSync(directory)).toEqual([]);
});

test("a failed write leaves nothing behind", async () => {
  const error = new Error("invalid_mutation");
  const result = await prepareWorkspaceData(directory, "demo", async (draft) => {
    await writeRow(draft);
    throw error;
  });
  expect(result).toEqual({ state: "failed", data: "demo", error });
  expect(readdirSync(root)).toEqual([]);
});

test("the rest of an interrupted write is dropped", async () => {
  mkdirSync(`${directory}.draft`);
  writeFileSync(join(`${directory}.draft`, "half"), "half");
  await prepareWorkspaceData(directory, "demo", writeRow);
  expect(readdirSync(directory)).toEqual(["row"]);
});
