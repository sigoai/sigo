import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import sharp from "sharp";
import { afterEach, describe, expect, test } from "vitest";

import type { Board } from "./boards.ts";
import { recordReport } from "./conformance-status.ts";
import {
  DEFAULT_CONFORMANCE_THRESHOLD,
  runConformance,
  type ImplementationSource,
} from "./conformance.ts";
import type { BoardEntry } from "./manifest.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot() {
  const root = mkdtempSync(join(tmpdir(), "design-conformance-"));
  roots.push(root);
  return root;
}

const WIDTH = 20;
const HEIGHT = 10;
type Rgb = [number, number, number];

/** A WIDTH x HEIGHT PNG filled with `base`, with the listed pixels painted `paint`. */
async function png(
  base: Rgb,
  paint: { color: Rgb; pixels: [number, number][] } = { color: base, pixels: [] },
) {
  const data = Buffer.alloc(WIDTH * HEIGHT * 4);
  for (let index = 0; index < WIDTH * HEIGHT; index++) data.set([...base, 255], index * 4);
  for (const [x, y] of paint.pixels) data.set([...paint.color, 255], (y * WIDTH + x) * 4);
  return sharp(data, { raw: { width: WIDTH, height: HEIGHT, channels: 4 } })
    .png()
    .toBuffer();
}

const GREY: Rgb = [128, 128, 128];
const RED: Rgb = [230, 20, 60];
/** Left half of the image: 100 of 200 pixels. */
const LEFT_HALF = Array.from({ length: 100 }, (_, index): [number, number] => [
  index % 10,
  Math.floor(index / 10),
]);

const board: Board = {
  name: "ChatToolRow",
  file: "ChatToolRow.dc.html",
  title: "Component · Chat tool row",
  group: "Shared components",
  axes: [{ name: "kind", options: ["same", "slight", "large", "lost", "skip", "e2e"] }],
  themes: [],
  size: { width: WIDTH, height: HEIGHT },
};

const entry = (kind: string, extra: Partial<BoardEntry> = {}): BoardEntry => ({
  board: "ChatToolRow",
  state: { kind },
  platform: "desktop",
  target: { component: "apps/web/src/ui/chat-tool-row.tsx#ChatToolRow" },
  fixture: "gallery:chat-tool-row",
  status: "implemented",
  ...extra,
});

/** Implementation screenshots by state: identical, 1 pixel off, half the image off, and none. */
async function gallerySource(): Promise<ImplementationSource> {
  const images: Record<string, Buffer> = {
    same: await png(GREY),
    slight: await png(GREY, { color: RED, pixels: [[3, 4]] }),
    large: await png(GREY, { color: RED, pixels: LEFT_HALF }),
  };
  return {
    kind: "gallery",
    capture: async (requests) =>
      requests.map((request) => {
        const image = images[request.shot.state.kind ?? ""];
        return image === undefined
          ? { status: "missing", reason: "Gallery page chat-tool-row has no block for this state" }
          : { status: "captured", png: image };
      }),
  };
}

async function run(entries: BoardEntry[], options: { boardNames?: string[] } = {}) {
  const root = tempRoot();
  const boardPng = await png(GREY);
  const report = await runConformance(root, {
    boards: [board],
    entries,
    boardNames: options.boardNames ?? ["ChatToolRow"],
    sources: [await gallerySource()],
    render: async (targets) => targets.map(() => boardPng),
    out: join(root, ".scratch/design-conformance"),
  });
  return { root, report };
}

const byKind = (report: Awaited<ReturnType<typeof run>>["report"], kind: string) =>
  report.results.find((result) => result.state.kind === kind);

describe("design conformance", () => {
  test("identical, slightly different, and clearly different screenshots get their diff ratio and verdict", async () => {
    const { report } = await run([entry("same"), entry("slight"), entry("large")]);
    expect(byKind(report, "same")).toMatchObject({
      status: "pass",
      threshold: DEFAULT_CONFORMANCE_THRESHOLD,
      diff: { pixels: 0, total: 200, ratio: 0 },
    });
    expect(byKind(report, "slight")).toMatchObject({
      status: "pass",
      diff: { pixels: 1, total: 200, ratio: 0.005 },
    });
    expect(byKind(report, "large")).toMatchObject({
      status: "over-threshold",
      diff: { pixels: 100, total: 200, ratio: 0.5 },
    });
  });

  test("a per-state threshold in the manifest overrides the global default", async () => {
    const { report } = await run([
      entry("slight", { conformance: { threshold: 0.001 } }),
      entry("large", { conformance: { threshold: 0.6 } }),
    ]);
    expect(byKind(report, "slight")).toMatchObject({ status: "over-threshold", threshold: 0.001 });
    expect(byKind(report, "large")).toMatchObject({ status: "pass", threshold: 0.6 });
  });

  test("colour shifts within the per-channel tolerance do not count as different pixels", async () => {
    const root = tempRoot();
    const report = await runConformance(root, {
      boards: [board],
      entries: [entry("same")],
      boardNames: [],
      sources: [
        {
          kind: "gallery",
          capture: async (requests) =>
            Promise.all(
              requests.map(async () => ({
                status: "captured" as const,
                png: await png([138, 128, 118]),
              })),
            ),
        },
      ],
      render: async (targets) => Promise.all(targets.map(() => png(GREY))),
      out: join(root, "out"),
    });
    expect(report.results[0]).toMatchObject({ status: "pass", diff: { pixels: 0 } });
  });

  test("states without an implementation screenshot are missing, not failures; states covered by an exception are not compared", async () => {
    const { report } = await run([
      entry("lost"),
      entry("e2e", { fixture: "e2e:tooling/tests/chat.spec.ts#Chat" }),
      entry("same|skip", {
        exceptions: [
          {
            state: { kind: "skip" },
            what: "Elapsed time is static",
            reason: "Live timer cannot be pinned in the Gallery",
            ticket: "SIGO-1",
          },
        ],
      }),
    ]);
    expect(byKind(report, "same")).toMatchObject({ status: "pass" });
    expect(byKind(report, "lost")).toMatchObject({
      status: "missing-implementation",
      reason: "Gallery page chat-tool-row has no block for this state",
      diff: null,
    });
    expect(byKind(report, "e2e")).toMatchObject({
      status: "missing-implementation",
      source: "e2e",
      reason: "No implementation screenshot source for e2e fixtures yet",
    });
    expect(byKind(report, "skip")).toMatchObject({
      status: "exception",
      reason: "Live timer cannot be pinned in the Gallery",
      diff: null,
      images: null,
    });
  });

  test("legacy deviations migrated from the hand-maintained manifest do not skip comparison", async () => {
    const { report } = await run([
      entry("large", {
        legacyDeviations: [{ what: "Older copy", reason: "Copy update pending", ticket: "SIGO-2" }],
      }),
    ]);
    expect(byKind(report, "large")).toMatchObject({ status: "over-threshold", reason: null });
    expect(report.summary.exception).toBe(0);
  });

  test("each state goes to the first source of its fixture kind that accepts the fixture", async () => {
    const root = tempRoot();
    const seen: Record<string, string[]> = { workbench: [], other: [] };
    const recording = (
      name: string,
      accepts?: ImplementationSource["accepts"],
    ): ImplementationSource => ({
      kind: "manual",
      ...(accepts === undefined ? {} : { accepts }),
      capture: async (requests) =>
        requests.map((request) => {
          seen[name]!.push(request.shot.state.kind ?? "");
          return { status: "missing", reason: `${name} has no screenshot` };
        }),
    });
    const report = await runConformance(root, {
      boards: [board],
      entries: [
        entry("same", { fixture: "manual:verify-web" }),
        entry("slight", { fixture: "manual:verify-desktop" }),
        entry("large", { fixture: "manual:verify-mobile" }),
      ],
      boardNames: [],
      sources: [
        recording(
          "workbench",
          (fixture) => fixture.kind === "manual" && fixture.skill !== "verify-mobile",
        ),
        recording("other"),
      ],
      render: async (targets) => Promise.all(targets.map(() => png(GREY))),
      out: join(root, "out"),
    });
    expect(seen).toEqual({ workbench: ["same", "slight"], other: ["large"] });
    expect(byKind(report, "large")).toMatchObject({ reason: "other has no screenshot" });
  });

  test("a cropping source compares content boxes, ignoring board margins and the implementation's frame", async () => {
    const root = tempRoot();
    /** `width` x `height` of `page`, an optional 1px `frame` inset by `inset`, and a 6x2 red/white block at (`x`, `y`). */
    const canvas = (
      width: number,
      height: number,
      page: Rgb,
      block: { x: number; y: number },
      frame?: { color: Rgb; inset: number; fill: Rgb },
    ) => {
      const data = Buffer.alloc(width * height * 4);
      const paint = (x: number, y: number, color: Rgb) =>
        data.set([...color, 255], (y * width + x) * 4);
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) paint(x, y, page);
      if (frame) {
        const { inset, color, fill } = frame;
        for (let y = inset; y < height - inset; y++)
          for (let x = inset; x < width - inset; x++) {
            const edge =
              y === inset || y === height - inset - 1 || x === inset || x === width - inset - 1;
            paint(x, y, edge ? color : fill);
          }
      }
      for (let dy = 0; dy < 2; dy++)
        for (let dx = 0; dx < 6; dx++)
          paint(block.x + dx, block.y + dy, dx % 2 === 0 ? RED : [255, 255, 255]);
      return sharp(data, { raw: { width, height, channels: 4 } })
        .png()
        .toBuffer();
    };
    const boardPng = await canvas(40, 20, GREY, { x: 7, y: 5 });
    const framed = await canvas(
      36,
      24,
      [240, 240, 240],
      { x: 12, y: 9 },
      {
        color: [60, 60, 60],
        inset: 2,
        fill: GREY,
      },
    );
    const source = (crop: boolean): ImplementationSource => ({
      kind: "gallery",
      crop,
      capture: async (requests) => requests.map(() => ({ status: "captured", png: framed })),
    });
    const compare = (crop: boolean) =>
      runConformance(root, {
        boards: [board],
        entries: [entry("same")],
        boardNames: [],
        sources: [source(crop)],
        render: async (targets) => targets.map(() => boardPng),
        out: join(root, `out-${crop}`),
      });
    expect((await compare(true)).results[0]).toMatchObject({
      status: "pass",
      diff: {
        pixels: 0,
        boardSize: { width: 6, height: 2 },
        implementationSize: { width: 6, height: 2 },
      },
    });
    expect((await compare(false)).results[0]).toMatchObject({ status: "over-threshold" });
  });

  test("a fixture no source accepts is missing with the fixture named", async () => {
    const root = tempRoot();
    const report = await runConformance(root, {
      boards: [board],
      entries: [entry("same", { fixture: "manual:verify-mobile" })],
      boardNames: [],
      sources: [
        {
          kind: "manual",
          accepts: (fixture) => fixture.kind === "manual" && fixture.skill === "verify-web",
          capture: async (requests) => requests.map(() => ({ status: "missing", reason: "-" })),
        },
      ],
      render: async (targets) => Promise.all(targets.map(() => png(GREY))),
      out: join(root, "out"),
    });
    expect(report.results[0]).toMatchObject({
      status: "missing-implementation",
      reason: "No implementation screenshot source for manual:verify-mobile fixtures yet",
    });
  });

  test("the summary counts the four outcomes and only states with an implementation target and a fixture are checked", async () => {
    const { report } = await run([
      entry("same"),
      entry("large"),
      entry("lost"),
      entry("skip", {
        exceptions: [{ state: { kind: "skip" }, what: "Animated", reason: "Not comparable" }],
      }),
      entry("slight", { fixture: undefined }),
      entry("slight", { target: {} }),
    ]);
    expect(report.summary).toEqual({
      total: 4,
      pass: 1,
      "over-threshold": 1,
      "missing-implementation": 1,
      exception: 1,
    });
  });

  test("platform records sharing a state and fixture are compared once", async () => {
    const { report } = await run([entry("same"), entry("same", { platform: "web" })]);
    expect(report.results).toHaveLength(1);
    expect(report.results[0]).toMatchObject({ platforms: ["desktop", "web"], entries: [0, 1] });
  });

  test("platform filtering keeps only records of the named platforms", async () => {
    const root = tempRoot();
    const report = await runConformance(root, {
      boards: [board],
      entries: [
        entry("same"),
        entry("slight", { platform: "ios" }),
        entry("large", { platform: "web" }),
      ],
      boardNames: [],
      platforms: ["web", "desktop"],
      sources: [await gallerySource()],
      render: async (targets) => Promise.all(targets.map(() => png(GREY))),
      out: join(root, "out"),
    });
    expect(report.results.map((result) => [result.state.kind, result.entries])).toEqual([
      ["same", [0]],
      ["large", [2]],
    ]);
  });

  test("boards not named are skipped", async () => {
    const { report } = await run([entry("same")], { boardNames: ["OtherBoard"] });
    expect(report.results).toEqual([]);
  });

  test("compared states write the board, implementation, diff highlight and side-by-side images", async () => {
    const { root, report } = await run([entry("large")]);
    const images = byKind(report, "large")?.images;
    expect(images).toEqual({
      board: ".scratch/design-conformance/ChatToolRow/kind-large.fixed.board.png",
      implementation: ".scratch/design-conformance/ChatToolRow/kind-large.fixed.implementation.png",
      diff: ".scratch/design-conformance/ChatToolRow/kind-large.fixed.diff.png",
      sideBySide: ".scratch/design-conformance/ChatToolRow/kind-large.fixed.compare.png",
    });
    for (const path of Object.values(images ?? {})) expect(existsSync(join(root, path))).toBe(true);
    const diff = await sharp(readFileSync(join(root, images!.diff)))
      .raw()
      .toBuffer({
        resolveWithObject: true,
      });
    expect(diff.info).toMatchObject({ width: WIDTH, height: HEIGHT });
    const compare = await sharp(readFileSync(join(root, images!.sideBySide))).metadata();
    expect(compare.width).toBeGreaterThan(3 * WIDTH);
    expect(
      JSON.parse(readFileSync(join(root, ".scratch/design-conformance/report.json"), "utf8")),
    ).toEqual(report);
  });

  test("screenshots of different sizes count the uncovered area as different", async () => {
    const root = tempRoot();
    const wide = await sharp({
      create: {
        width: WIDTH * 2,
        height: HEIGHT,
        channels: 4,
        background: { r: 128, g: 128, b: 128, alpha: 1 },
      },
    })
      .png()
      .toBuffer();
    const report = await runConformance(root, {
      boards: [board],
      entries: [entry("same")],
      boardNames: [],
      sources: [
        {
          kind: "gallery",
          capture: async (requests) =>
            requests.map(() => ({ status: "captured" as const, png: wide })),
        },
      ],
      render: async (targets) => Promise.all(targets.map(() => png(GREY))),
      out: join(root, "out"),
    });
    expect(report.results[0]).toMatchObject({
      status: "over-threshold",
      diff: {
        pixels: 200,
        total: 400,
        ratio: 0.5,
        boardSize: { width: WIDTH, height: HEIGHT },
        implementationSize: { width: WIDTH * 2, height: HEIGHT },
      },
    });
  });

  test("recording a report keeps compared outcomes only and replaces just the boards it covered", async () => {
    const { root, report } = await run([entry("same"), entry("large"), entry("lost")]);
    mkdirSync(join(root, "docs/design"), { recursive: true });
    const other = {
      board: "OtherBoard",
      file: "default.fixed.png",
      fixture: "gallery:other",
      status: "pass",
    };
    const stale = {
      board: "ChatToolRow",
      file: "kind-gone.fixed.png",
      fixture: "gallery:chat-tool-row",
      status: "pass",
    };
    writeFileSync(
      join(root, "docs/design/conformance-results.json"),
      JSON.stringify({ version: 1, results: [stale, other] }),
    );

    recordReport(root, report, ["ChatToolRow"]);

    const record = JSON.parse(
      readFileSync(join(root, "docs/design/conformance-results.json"), "utf8"),
    );
    expect(record.version).toBe(1);
    expect(record.results).toEqual([
      {
        board: "ChatToolRow",
        file: "kind-large.fixed.png",
        fixture: "gallery:chat-tool-row",
        status: "over-threshold",
      },
      {
        board: "ChatToolRow",
        file: "kind-same.fixed.png",
        fixture: "gallery:chat-tool-row",
        status: "pass",
      },
      other,
    ]);
  });
});
