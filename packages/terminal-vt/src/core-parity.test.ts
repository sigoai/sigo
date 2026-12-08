import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import { readThroughCore } from "../test/core.ts";
import { featureStream, floodStream } from "../test/streams.ts";
import { engineText } from "../test/text.ts";
import { loadVtModule, vtWasmPath } from "./node.ts";
import { createVtRuntime, RECENT_SCROLLBACK_LINES } from "./vt.ts";

// Expected values come from real herdr-core: `hc read --lines` text after feeding the same bytes into an isolated core (pinned to the same Ghostty commit).
// When SIGO_TEST_HC is set, compare live against the isolated core and verify recorded fixtures still match;
// when SIGO_VT_FIXTURE_UPDATE=1, write live readings back to test/fixtures. Otherwise compare against recorded fixtures only.
const hc = process.env.SIGO_TEST_HC;
const update = process.env.SIGO_VT_FIXTURE_UPDATE === "1";
const available = vtWasmPath() !== undefined || process.env.CI !== undefined;

const fixtureSchema = z.object({
  hc: z.string(),
  cols: z.number().int(),
  rows: z.number().int(),
  lines: z.number().int(),
  complete: z.boolean(),
  sha256: z.string(),
  head: z.array(z.string()),
  tail: z.array(z.string()),
});
type Fixture = z.infer<typeof fixtureSchema>;

const encoder = new TextEncoder();
const CASES = {
  // Default grid is 200x120 for a new core terminal.
  features: () => encoder.encode(featureStream()),
  flood: () => encoder.encode(floodStream(200, 120, 400).join("")),
} as const;

function fixturePath(name: string) {
  return fileURLToPath(new URL(`../test/fixtures/core-read-${name}.json`, import.meta.url));
}

function summarize(
  text: string,
  cols: number,
  rows: number,
  complete: boolean,
  version: string,
): Fixture {
  const lines = text.split("\n");
  return {
    hc: version,
    complete,
    cols,
    rows,
    lines: lines.length,
    sha256: createHash("sha256").update(text).digest("hex"),
    head: lines.slice(0, 8),
    tail: lines.slice(-8),
  };
}

async function engineRead(bytes: Uint8Array, cols: number, rows: number) {
  const runtime = await createVtRuntime(await loadVtModule());
  const vt = runtime.createTerminal(cols, rows, RECENT_SCROLLBACK_LINES);
  vt.write(bytes);
  const text = engineText(vt);
  vt.free();
  return text;
}

describe.runIf(available)("引擎屏幕与历史的文字与真实 core 一致", () => {
  for (const [name, stream] of Object.entries(CASES)) {
    it.runIf(hc !== undefined)(`${name}：现场对照隔离 core`, async () => {
      const bytes = stream();
      const core = readThroughCore(hc ?? "hc", bytes, RECENT_SCROLLBACK_LINES + 200);
      const expected = core.text.split("\n");
      const lines = (await engineRead(bytes, core.cols, core.rows)).split("\n");
      // If core's scrollback cap is smaller than local, it returned only the lines it retained: compare the trailing matching lines.
      expect(core.complete ? lines : lines.slice(-expected.length)).toEqual(expected);
      const live = summarize(core.text, core.cols, core.rows, core.complete, core.version);
      if (update) writeFileSync(fixturePath(name), `${JSON.stringify(live, null, 2)}\n`);
      const recorded = fixtureSchema.parse(JSON.parse(readFileSync(fixturePath(name), "utf8")));
      expect(live.sha256).toBe(recorded.sha256);
    });

    it(`${name}：与记录的 core 读数一致`, async () => {
      const fixture = fixtureSchema.parse(JSON.parse(readFileSync(fixturePath(name), "utf8")));
      const all = (await engineRead(stream(), fixture.cols, fixture.rows)).split("\n");
      const lines = fixture.complete ? all : all.slice(-fixture.lines);
      const text = lines.join("\n");
      expect({ head: lines.slice(0, 8), tail: lines.slice(-8), lines: lines.length }).toEqual({
        head: fixture.head,
        tail: fixture.tail,
        lines: fixture.lines,
      });
      expect(createHash("sha256").update(text).digest("hex")).toBe(fixture.sha256);
    });
  }
});
