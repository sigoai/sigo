import { describe, expect, it } from "vitest";

import { sanitizePastedHtml, shouldParsePastedMarkdown } from "./paste-preservation.ts";

describe("Paste preservation helpers (SIGO-795)", () => {
  it("strips scripts/styles and downgrades unsupported embeds to plain text without dropping content", () => {
    const html = [
      "<style>.x { color: red; }</style>",
      "<script>alert(1)</script>",
      "<h2>Release notes</h2>",
      '<iframe src="https://figma.com/embed/checkout" title="Checkout flow embed"></iframe>',
      '<video src="https://cdn.example.com/demo.mp4">Safari demo clip</video>',
      '<custom-embed data-id="9">Widget fallback text</custom-embed>',
    ].join("");

    const sanitized = sanitizePastedHtml(html);
    expect(sanitized).not.toContain("<script");
    expect(sanitized).not.toContain("alert(1)");
    expect(sanitized).not.toContain("<style");
    expect(sanitized).not.toContain("<iframe");
    expect(sanitized).not.toContain("<video");
    expect(sanitized).toContain("<h2>Release notes</h2>");
    expect(sanitized).toContain("Checkout flow embed");
    expect(sanitized).toContain("https://figma.com/embed/checkout");
    expect(sanitized).toContain("Safari demo clip");
    expect(sanitized).toContain("Widget fallback text");
  });

  it("normalizes GitHub alert HTML into Callout markup and flattens complex table cells", () => {
    const githubAlert = [
      '<div class="markdown-alert markdown-alert-warning">',
      '<p class="markdown-alert-title">Warning</p>',
      "<p>Rotate sandbox keys before cutover.</p>",
      "</div>",
    ].join("");
    const normalizedAlert = sanitizePastedHtml(githubAlert);
    expect(normalizedAlert).toContain('data-type="callout"');
    expect(normalizedAlert).toContain('data-callout-variant="WARNING"');
    expect(normalizedAlert).toContain("Rotate sandbox keys before cutover.");
    expect(normalizedAlert).not.toContain("markdown-alert-title");

    const complexTable = [
      "<table><tr>",
      '<td colspan="2" rowspan="3"><ul><li>First item</li><li>Second item</li></ul></td>',
      "</tr></table>",
    ].join("");
    const normalizedTable = sanitizePastedHtml(complexTable);
    expect(normalizedTable).not.toContain("colspan");
    expect(normalizedTable).not.toContain("rowspan");
    expect(normalizedTable).not.toContain("<ul>");
    expect(normalizedTable).toContain("First item");
    expect(normalizedTable).toContain("Second item");
  });

  it("detects structured Markdown plain text while leaving ordinary prose untouched", () => {
    expect(shouldParsePastedMarkdown("# Heading\n\nBody text")).toBe(true);
    expect(shouldParsePastedMarkdown("- [ ] First task\n- [x] Second task")).toBe(true);
    expect(shouldParsePastedMarkdown("> [!NOTE]\n> Callout text")).toBe(true);
    expect(shouldParsePastedMarkdown("| A | B |\n| --- | --- |\n| 1 | 2 |")).toBe(true);
    expect(
      shouldParsePastedMarkdown("<details>\n<summary>Info</summary>\n\nBody\n</details>"),
    ).toBe(true);
    expect(shouldParsePastedMarkdown("```ts\nconst x = 1;\n```")).toBe(true);
    expect(shouldParsePastedMarkdown("See **important** [docs](https://sigo.sh).")).toBe(true);

    expect(shouldParsePastedMarkdown("Just a plain sentence with no markdown.")).toBe(false);
    expect(shouldParsePastedMarkdown("https://example.com/path/to/page")).toBe(false);
    expect(shouldParsePastedMarkdown("   ")).toBe(false);
  });
});
