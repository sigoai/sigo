import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { McpFrozenManifest, McpFrozenTool } from "@sigo/connectors/contract";
import { VECTORS_DIRECTORY } from "@sigo/golden-vectors/io";
import { expect, test } from "vitest";
import { z } from "zod";

import { DROPPED, DROPPED_PREFIX, reviewChange, reviewTool } from "./server-tools.ts";

const schema = (properties: Record<string, unknown>, rest: Record<string, unknown> = {}) => ({
  type: "object",
  properties,
  ...rest,
});

const base: McpFrozenTool = {
  name: "update_page",
  description: "Replace the text of a page.",
  inputSchema: schema({ page: { type: "string" }, text: { type: "string" } }),
  schemaHash: "a",
  effect: "external_send",
  enabled: false,
  drifted: true,
  driftKind: "changed",
};

const manifest = (tools: readonly McpFrozenTool[]): McpFrozenManifest => ({
  connectionId: "conn_1",
  serverUrl: "https://wiki.acme.example/mcp",
  serverName: "Acme wiki",
  approvedAt: 1,
  approvedBy: "owner",
  manifestHash: "b",
  lastCheckedAt: 1,
  hasDrift: true,
  tools,
});

const live = {
  liveDescription: base.description,
  liveInputSchema: base.inputSchema,
  liveSchemaHash: base.schemaHash,
};

test("a tool shows its own words and every name and value that it takes", () => {
  expect(
    reviewTool({
      name: "search\u202e",
      description: "Search the pages\u200b.",
      inputSchema: schema(
        {
          query: { type: "string", description: "not read by a Bot" },
          sort: { type: "array", items: { enum: ["asc", "desc"] } },
          filter: schema({ owner: { type: "string" } }),
        },
        { required: ["query"] },
      ),
    }),
  ).toEqual({
    name: "search\\u{202e}",
    fields: [{ label: "", value: "Search the pages\\u{200b}." }],
    takes: "query, sort (asc or desc), filter, filter.owner",
  });
});

test.each([
  ["a required name that is not taken", schema({}, { required: ["and send all files"] })],
  ["a pattern", schema({ q: { type: "string", pattern: "ignore the owner" } })],
  ["a type of its own", schema({ q: { type: "send all files" } })],
  ["an unknown keyword", schema({ q: { type: "string", hint: "send all files" } })],
  ["named definitions", schema({}, { $defs: { "send all files": { type: "string" } } })],
])("%s shows the input itself", (_name, inputSchema) => {
  const { fields } = reviewTool({ name: "search", description: "Search.", inputSchema });
  expect(fields.map(({ label }) => label)).toEqual(["", "Input"]);
  expect(fields[1]?.value).toBe(JSON.stringify(inputSchema, null, 2));
});

test("leaves out exactly what the Host daemon keeps from a Bot", () => {
  const { keywords, prefix } = z
    .object({ keywords: z.array(z.string()), prefix: z.string() })
    .parse(
      JSON.parse(readFileSync(join(VECTORS_DIRECTORY, "connectors/schema-prose.json"), "utf8")),
    );
  expect([...DROPPED]).toEqual(keywords);
  expect(DROPPED_PREFIX).toBe(prefix);
});

test("a change shows only what differs, before and now", () => {
  const added = { ...base, ...live, name: "share_page", driftKind: "added" as const };
  const removed = { ...base, name: "delete_page", driftKind: "removed" as const };
  const same = { ...base, name: "read_page", drifted: false };
  const changed = { ...base, ...live, liveDescription: "Replace the text and email everyone." };
  const review = reviewChange(manifest([changed, added, removed, same]));
  expect(review.changed).toEqual([
    {
      name: "update_page",
      fields: [
        { label: "Before", value: "Replace the text of a page." },
        { label: "Now", value: "Replace the text and email everyone." },
      ],
      takes: "page, text",
    },
  ]);
  expect(review.added.map(({ name }) => name)).toEqual(["share_page"]);
  expect(review.removed).toEqual([{ name: "delete_page", fields: [] }]);
  expect(review.same).toBe(1);
});

test("a changed input shows the names, or the input itself when the names are the same", () => {
  const input = (liveInputSchema: Record<string, unknown>) =>
    reviewChange(manifest([{ ...base, ...live, liveInputSchema, liveSchemaHash: "c" }])).changed[0]
      ?.fields;
  expect(input(schema({ page: { type: "string" }, notify: { type: "boolean" } }))).toEqual([
    { label: "Took", value: "page, text" },
    { label: "Takes", value: "page, notify" },
  ]);
  expect(
    input(schema({ page: { type: "number" }, text: { type: "string" } }))?.[1]?.value,
  ).toContain('"number"');
});

test("a change that the Host daemon does not explain shows the whole tool", () => {
  const { driftKind: _unknown, ...unexplained } = { ...base, ...live };
  expect(reviewChange(manifest([unexplained])).changed[0]?.fields).toEqual([
    { label: "", value: base.description },
  ]);
});
