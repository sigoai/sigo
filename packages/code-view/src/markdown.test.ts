import { describe, expect, test } from "vitest";

import {
  isMarkdownPath,
  parseMarkdownToMdast,
  resolveMarkdownLinkTarget,
  slugifyHeading,
} from "./markdown.ts";

describe("Markdown mdast parser and path helpers", () => {
  test("identifies Markdown file paths case-insensitively", () => {
    expect(isMarkdownPath("GLOSSARY.md")).toBe(true);
    expect(isMarkdownPath("docs/design/README.MD")).toBe(true);
    expect(isMarkdownPath("notes/guide.markdown")).toBe(true);
    expect(isMarkdownPath("apps/web/src/index.tsx")).toBe(false);
    expect(isMarkdownPath("README.md.bak")).toBe(false);
  });

  test("parses CommonMark and GFM (tables, strikethrough, task lists, fenced code) into mdast", () => {
    const source = [
      "# Glossary",
      "",
      "Use `Environment` and **Computer**.",
      "",
      "| Term | UI |",
      "| --- | --- |",
      "| Environment | ~~Host~~ Computer |",
      "",
      "- [x] Done item",
      "- [ ] Pending item",
      "",
      "```ts",
      "const x = 1;",
      "```",
    ].join("\n");

    const tree = parseMarkdownToMdast(source);
    expect(tree.type).toBe("root");

    const nodeTypes = tree.children.map((node) => node.type);
    expect(nodeTypes).toEqual(["heading", "paragraph", "table", "list", "code"]);

    expect(tree.children[4]).toMatchObject({
      type: "code",
      lang: "ts",
      value: "const x = 1;",
    });

    expect(tree.children[3]).toMatchObject({
      type: "list",
      children: [
        { type: "listItem", checked: true },
        { type: "listItem", checked: false },
      ],
    });
  });

  test("resolves relative file links, in-document anchors, external URLs, and rejects unsafe or escaping links", () => {
    expect(resolveMarkdownLinkTarget("docs/adr/0039.md", "./0038.md")).toEqual({
      kind: "file",
      path: "docs/adr/0038.md",
    });
    expect(resolveMarkdownLinkTarget("docs/adr/0039.md", "../../GLOSSARY.md#environment")).toEqual({
      kind: "file",
      path: "GLOSSARY.md",
      hash: "environment",
    });
    expect(resolveMarkdownLinkTarget("README.md", "docs/domain-model.md")).toEqual({
      kind: "file",
      path: "docs/domain-model.md",
    });
    expect(resolveMarkdownLinkTarget("README.md", "#agent-states")).toEqual({
      kind: "anchor",
      hash: "agent-states",
    });
    expect(resolveMarkdownLinkTarget("README.md", "https://example.com/docs")).toEqual({
      kind: "external",
      href: "https://example.com/docs",
    });
    expect(resolveMarkdownLinkTarget("README.md", "http://localhost:3000")).toEqual({
      kind: "external",
      href: "http://localhost:3000",
    });

    // Path traversal escaping above repo root and dangerous schemes must be rejected.
    expect(resolveMarkdownLinkTarget("docs/guide.md", "../../../etc/passwd")).toEqual({
      kind: "unsafe",
    });
    expect(resolveMarkdownLinkTarget("README.md", "/etc/passwd")).toEqual({
      kind: "unsafe",
    });
    expect(resolveMarkdownLinkTarget("README.md", "javascript:alert(1)")).toEqual({
      kind: "unsafe",
    });
    expect(
      resolveMarkdownLinkTarget("README.md", "data:text/html,<script>alert(1)</script>"),
    ).toEqual({
      kind: "unsafe",
    });
    expect(resolveMarkdownLinkTarget("README.md", "vbscript:msgbox(1)")).toEqual({
      kind: "unsafe",
    });
    expect(resolveMarkdownLinkTarget("README.md", "   ")).toEqual({
      kind: "unsafe",
    });
  });

  test("slugifies heading text deterministically", () => {
    expect(slugifyHeading("Agent states")).toBe("agent-states");
    expect(slugifyHeading("Machine target (`hc machine`)")).toBe("machine-target-hc-machine");
    expect(slugifyHeading("  Hello   World!  ")).toBe("hello-world");
  });
});
