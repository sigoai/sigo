import { describe, expect, it } from "vitest";

import { comparisonHtml, formatDiffLine, parseArgs } from "./side-by-side.mjs";

describe("side-by-side args", () => {
  it("accepts the three required flags for a file impl and defaults to dpr 2 and dark theme", () => {
    expect(parseArgs(["--impl", "a.png", "--board", "b.png", "--out", "c.png"])).toMatchObject({
      impl: "a.png",
      board: "b.png",
      out: "c.png",
      dpr: 2,
      theme: "dark",
      implIsUrl: false,
    });
  });

  it("requires --size when --impl is a URL without --selector", () => {
    expect(() =>
      parseArgs(["--impl", "http://127.0.0.1:5173/", "--board", "b.png", "--out", "c.png"]),
    ).toThrow("--size");
    expect(
      parseArgs([
        "--impl",
        "http://127.0.0.1:5173/",
        "--board",
        "b.png",
        "--out",
        "c.png",
        "--size",
        "1440x900",
        "--theme",
        "light",
      ]),
    ).toMatchObject({ implIsUrl: true, size: { width: 1440, height: 900 }, theme: "light" });
  });

  it("allows omitting --size when --selector is given and defaults viewport to 1024x768", () => {
    expect(
      parseArgs([
        "--impl",
        "http://127.0.0.1:5173/gallery.html?entry=pane-card",
        "--board",
        "b.png",
        "--out",
        "c.png",
        "--selector",
        "[data-slot=pane-card]",
      ]),
    ).toMatchObject({ selector: "[data-slot=pane-card]", size: { width: 1024, height: 768 } });
    expect(() =>
      parseArgs(["--impl", "a.png", "--board", "b.png", "--out", "c.png", "--selector", "x"]),
    ).toThrow("--selector is only valid");
  });

  it("rejects unknown flags, missing values, and invalid values", () => {
    expect(() =>
      parseArgs(["--impl", "a.png", "--board", "b.png", "--out", "c.png", "--diff", "1"]),
    ).toThrow("Unknown argument --diff");
    expect(() => parseArgs(["--impl", "--board", "b.png", "--out", "c.png"])).toThrow(
      "--impl is missing a value",
    );
    expect(() => parseArgs(["--impl", "a.png", "--board", "b.png", "--out", "c.jpg"])).toThrow(
      ".png",
    );
    expect(() =>
      parseArgs(["--impl", "a.png", "--board", "b.png", "--out", "c.png", "--theme", "sepia"]),
    ).toThrow("dark or light");
  });
});

describe("side-by-side comparison page", () => {
  it("renders both columns with English labels when both images exist", () => {
    const html = comparisonHtml({
      title: "PaneCard status=attention · dark",
      impl: { name: "impl.png", src: "data:image/png;base64,AA" },
      board: { name: "board.png", src: "data:image/png;base64,BB" },
    });
    expect(html.match(/<img /g)).toHaveLength(2);
    expect(html).toContain("PaneCard status=attention · dark");
    expect(html).toContain("<b>Implementation</b>");
    expect(html).toContain("<b>Board</b>");
    expect(html).toContain("<b>Diff</b>");
  });

  it("shows a render hint placeholder when board PNG is missing", () => {
    const html = comparisonHtml({
      title: "<x>",
      impl: { name: "impl.png", src: "data:image/png;base64,AA" },
      board: undefined,
    });
    expect(html.match(/<img /g)).toHaveLength(1);
    expect(html).toContain("pnpm design:render");
    expect(html).toContain("&lt;x&gt;");
    expect(html).toContain("No board PNG");
  });

  it("formats English diff summary lines", () => {
    expect(formatDiffLine("0.0125:420", true)).toBe("Diff: 1.25% (420 pixels)");
    expect(formatDiffLine("", true)).toBe("Diff: size mismatch, not computed");
    expect(formatDiffLine("", false)).toBe("Diff: board missing, not computed");
  });
});
