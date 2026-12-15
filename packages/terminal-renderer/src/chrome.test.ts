// Title bar layout from tokens and structured metadata only (SIGO-529): the expected positions below are the PaneCard header geometry worked
// out by hand from the board (32px row with a 1px rule, 14px leading pad, 16px mark, 8px gaps, 6px dot in a 16px glyph box, 24px menu
// button with a 14px glyph, 8px trailing pad), with a fake font where every character is 7px wide.
import { describe, expect, test } from "vitest";

import {
  ellipsize,
  layoutPaneChrome,
  MENU_VECTOR,
  type ChromeColor,
  type ChromePrimitive,
  type ChromeTextMeasure,
  type ChromeTokens,
  type PaneChrome,
} from "./chrome.ts";

const color = (r: number, g = r, b = r, alpha = 1): ChromeColor => ({ r, g, b, alpha });

const TOKENS: ChromeTokens = {
  fontFamily: "Probe Sans",
  fonts: {
    title: { size: 13, lineHeight: 18, weight: 600 },
    subtitle: { size: 13, lineHeight: 18, weight: 400 },
    caption: { size: 11, lineHeight: 16, weight: 400 },
  },
  colors: {
    cardFocused: color(1),
    card: color(2),
    cardSolo: color(18),
    rule: color(3),
    title: color(4),
    titleMuted: color(5),
    subtitle: color(6),
    caption: color(7),
    iconMuted: color(8),
    iconStrong: color(9),
    menu: color(10),
    attention: color(11),
    active: color(12),
    done: color(13),
    danger: color(14),
    ground: color(15),
    offline: color(16),
    divider: color(17),
  },
  metrics: {
    headerHeight: 32,
    rule: 1,
    padStart: 14,
    padEnd: 8,
    gap: 8,
    trailingGap: 6,
    icon: 16,
    statusBox: 16,
    dot: 6,
    exitedIcon: 12,
    offlineDot: 8,
    menuBox: 24,
    menuIcon: 14,
    radius: 16,
    dividerLine: 2,
    dragDim: 0.55,
  },
};

const MEASURE: ChromeTextMeasure = {
  width: (text) => Array.from(text).length * 7,
  metrics: () => ({ ascent: 12, descent: 3 }),
};

const MARK = { key: "mark", viewBox: [0, 0, 24, 24], layers: [] } as const;

function chrome(overrides: Partial<PaneChrome> = {}): PaneChrome {
  return {
    focused: true,
    title: "build",
    subtitle: "claude · main",
    icon: { vector: MARK, tone: "brand" },
    status: "active",
    muted: false,
    menu: true,
    ...overrides,
  };
}

const primitivesFor = (pane: PaneChrome, width = 400) =>
  layoutPaneChrome(pane, TOKENS, width, MEASURE).primitives;

const texts = (primitives: readonly ChromePrimitive[]) =>
  primitives.filter((primitive) => primitive.kind === "text");

describe("layoutPaneChrome", () => {
  test("reserves the measured DOM editor slot without painting the pane title", () => {
    const primitives = primitivesFor(chrome({ status: "done", titleEditorWidth: 155 }));
    expect(texts(primitives)).not.toContainEqual(expect.objectContaining({ text: "build" }));
    expect(texts(primitives)).toContainEqual(
      expect.objectContaining({ text: "claude · main", x: 201 }),
    );
  });

  test("holds the status and menu positions when a short title is edited", () => {
    const pane = chrome({ title: "sh", subtitle: undefined, titleGroupWidth: 155 });
    const regular = layoutPaneChrome(pane, TOKENS, 400, MEASURE);
    const editing = layoutPaneChrome({ ...pane, titleEditorWidth: 155 }, TOKENS, 400, MEASURE);
    expect(regular.activeStatusX).toBe(201);
    expect(editing.activeStatusX).toBe(regular.activeStatusX);
    expect(editing.primitives).toEqual(regular.primitives.filter(({ kind }) => kind !== "text"));
  });

  test("draws the backdrop with curved top corners and the bottom rule from tokens", () => {
    const [backdrop, rule] = primitivesFor(chrome());
    expect(backdrop).toEqual({
      kind: "rect",
      x: 0,
      y: 0,
      width: 400,
      height: 32,
      radius: [16, 16, 0, 0],
      fill: color(1),
    });
    expect(rule).toMatchObject({
      kind: "rect",
      x: 0,
      y: 31,
      width: 400,
      height: 1,
      fill: color(3),
    });
    const [dim] = primitivesFor(chrome({ focused: false }));
    expect(dim).toMatchObject({ fill: color(2) });
    const [solo] = primitivesFor(chrome({ focused: true, solo: true }));
    expect(solo).toMatchObject({ fill: color(18) });
  });

  test("places mark, title, subtitle, status dot, and menu like the PaneCard header", () => {
    const primitives = primitivesFor(chrome({ status: "done" }));
    expect(primitives).toContainEqual({
      kind: "icon",
      vector: MARK,
      x: 14,
      y: 7.5,
      size: 16,
      tint: color(8),
    });
    const [title, subtitle] = texts(primitives);
    // Line box 18px centred on the 31px row (top 6.5), font box 15px centred in it: baseline 6.5 + 1.5 + 12.
    expect(title).toEqual({
      kind: "text",
      text: "build",
      font: TOKENS.fonts.title,
      color: color(4),
      x: 38,
      baseline: 20,
      clipRight: 73,
    });
    expect(subtitle).toMatchObject({
      text: "claude · main",
      x: 81,
      clipRight: 81 + 91,
      color: color(6),
    });
    // Status glyph box after the title button (38 + 35 + 8 + 91) and an 8px gap; the 6px dot is centred in it.
    expect(primitives).toContainEqual({
      kind: "rect",
      x: 38 + 134 + 8 + 5,
      y: 12.5,
      width: 6,
      height: 6,
      radius: [3, 3, 3, 3],
      fill: color(13),
    });
    expect(primitives).toContainEqual({
      kind: "icon",
      vector: MENU_VECTOR,
      x: 400 - 8 - 24 + 5,
      y: 8.5,
      size: 14,
      tint: color(10),
    });
  });

  test.each([
    [400, 180],
    [200, 144],
    [128, 72],
  ])("anchors the In progress spinner after the painted text at width %i", (width, statusX) => {
    const active = layoutPaneChrome(chrome(), TOKENS, width, MEASURE);
    const done = layoutPaneChrome(chrome({ status: "done" }), TOKENS, width, MEASURE);
    expect(active.activeStatusX).toBe(statusX);
    expect(done.activeStatusX).toBeUndefined();
    expect(active.primitives).not.toContainEqual(
      expect.objectContaining({ kind: "rect", fill: TOKENS.colors.active }),
    );
    expect(texts(active.primitives)).toEqual(texts(done.primitives));
  });

  test("narrow cards ellipsize the subtitle before the title", () => {
    // Room for the title button: 200 - 8 - 24 - 8 (gap to trailing) - 38 - 8 - 16 = 98 -> title 35, gap 8, subtitle 55.
    let [title, subtitle] = texts(primitivesFor(chrome(), 200));
    expect(title).toMatchObject({ text: "build" });
    expect(subtitle).toMatchObject({ text: "claude…", clipRight: 81 + 55 });
    // Room 26: the subtitle has no room left and the title itself ellipsizes.
    [title, subtitle] = texts(primitivesFor(chrome(), 128));
    expect(title).toMatchObject({ text: "bu…", clipRight: 38 + 26 });
    expect(subtitle).toBeUndefined();
  });

  test("exited and offline cards mute the title and swap the status glyph; idle shows none", () => {
    const exited = primitivesFor(chrome({ status: "exited", muted: true }));
    expect(texts(exited)[0]).toMatchObject({ color: color(5) });
    expect(exited).toContainEqual(
      expect.objectContaining({ kind: "icon", x: 38 + 134 + 8, y: 9.5, size: 12, tint: color(15) }),
    );
    const offline = primitivesFor(chrome({ status: "offline", muted: true }));
    expect(offline).toContainEqual({
      kind: "rect",
      x: 38 + 134 + 8,
      y: 11.5,
      width: 8,
      height: 8,
      radius: [4, 4, 4, 4],
      stroke: color(16),
      strokeWidth: 1,
    });
    const idle = primitivesFor(chrome({ status: "idle" }));
    expect(idle.filter((primitive) => primitive.kind === "rect")).toHaveLength(2);
  });

  test("trailing caption sits before the menu and monochrome marks take their tone", () => {
    const primitives = primitivesFor(
      chrome({ caption: "Opening…", icon: { vector: MARK, tone: "strong" } }),
    );
    // Menu box starts at 368; 6px gap; caption 8 chars x 7 = 56 wide.
    expect(
      texts(primitives).find((text) => text.kind === "text" && text.text === "Opening…"),
    ).toMatchObject({
      x: 368 - 6 - 56,
      color: color(7),
      font: TOKENS.fonts.caption,
    });
    expect(primitives).toContainEqual(
      expect.objectContaining({ kind: "icon", vector: MARK, tint: color(9) }),
    );
  });

  test("the Terminal | Chat switch keeps its width clear before the caption (decision 0115)", () => {
    const primitives = primitivesFor(chrome({ caption: "Opening…", views: "chat" }));
    // Menu at 368; caption 56 wide at 306; 6px gap; switch 2 + (20 + 8 x 7) + (20 + 4 x 7) + 2 = 128 wide, from 172.
    const switchStart = 368 - 6 - 56 - 6 - 128;
    const ends = texts(primitives).flatMap((text) =>
      text.kind === "text" && text.text !== "Opening…" ? [text.clipRight] : [],
    );
    expect(ends).toHaveLength(2);
    expect(Math.max(...ends.map((end) => end ?? Infinity))).toBeLessThanOrEqual(switchStart);
  });

  test("grid size stays out of the painted title bar (screen readers only)", () => {
    const primitives = primitivesFor(chrome({ grid: { cols: 80, rows: 24 } }));
    expect(texts(primitives).map((text) => text.kind === "text" && text.text)).toEqual([
      "build",
      "claude · main",
    ]);
  });
});

describe("ellipsize", () => {
  test("keeps whole graphemes and trims trailing spaces before the ellipsis", () => {
    const measure = (value: string) => Array.from(value).length * 10;
    expect(ellipsize("fits", 40, measure)).toBe("fits");
    expect(ellipsize("ab cdef", 40, measure)).toBe("ab…");
    expect(
      ellipsize(
        "👩‍💻👩‍💻👩‍💻",
        25,
        (value) => Array.from(new Intl.Segmenter().segment(value)).length * 10,
      ),
    ).toBe("👩‍💻…");
    expect(ellipsize("abc", 5, measure)).toBe("");
  });
});
