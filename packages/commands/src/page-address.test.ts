import { readVectors } from "@sigo/golden-vectors/io";
import { expect, expectTypeOf, test } from "vitest";
import { z } from "zod";

import { buildPageAddress, dropForeignQuery, pageSchema, parsePageAddress } from "./index.ts";

const vectors = z
  .object({
    defaultService: z.string(),
    pages: z.array(z.object({ page: pageSchema, address: z.string() })),
    unknown: z.array(z.string()),
  })
  .parse(readVectors("pages/addresses.json"));

test.each(vectors.pages)("round-trips $address", ({ page, address }) => {
  expect(buildPageAddress(page, vectors.defaultService)).toBe(address);
  expect(parsePageAddress(address)).toStrictEqual(page);
});

test.each(vectors.unknown)("rejects %s", (address) => {
  expect(parsePageAddress(address)).toEqual({ kind: "unknown" });
});

test("rejects page values whose paths would resolve to a different page", () => {
  for (const page of [
    { kind: "computer", environmentId: ".." },
    { kind: "task", address: "edgex", taskId: "." },
    { kind: "tasks", address: "computers" },
    { kind: "workspace", address: "EXPLAINERS" },
    { kind: "documents", address: "Workspaces" },
  ]) {
    expect(pageSchema.safeParse(page).success).toBe(false);
  }
});

test("rejects unpaired UTF-16 surrogates before query decoding can replace them", () => {
  expect(parsePageAddress("/?settings=\ud800")).toEqual({ kind: "unknown" });
  expect(parsePageAddress("/?settings=\udc00")).toEqual({ kind: "unknown" });
});

test("omits the site's Service while keeping the other query values", () => {
  expect(
    buildPageAddress(
      { kind: "home", settings: "account", service: vectors.defaultService },
      vectors.defaultService,
    ),
  ).toBe("/?settings=account");
});

test("the page kind narrows a Task and a Document to their own fields", () => {
  const page = parsePageAddress("/edgex/tasks/EDG-1");
  if (page.kind === "task") {
    expectTypeOf(page.taskId).toEqualTypeOf<string>();
    expectTypeOf(page).not.toHaveProperty("document");
  }
  if (page.kind === "document") {
    expectTypeOf(page.document).toEqualTypeOf<string>();
    expectTypeOf(page).not.toHaveProperty("taskId");
  }
});

test("drops what other programs add to a link, and keeps the former addresses unknown", () => {
  const task = "/edgex/tasks/EDG-1";
  expect(dropForeignQuery(`${task}?utm_source=lark&comment=c%261&from=message`)).toBe(
    `${task}?comment=c%261`,
  );
  expect(dropForeignQuery(`${task}?utm_source=lark`)).toBe(task);
  expect(dropForeignQuery(task)).toBe(task);
  // A key of ours that stands twice stays an error.
  expect(parsePageAddress(dropForeignQuery(`${task}?comment=a&comment=b`)).kind).toBe("unknown");
  expect(parsePageAddress(dropForeignQuery("/?bot=b-1")).kind).toBe("unknown");
});
