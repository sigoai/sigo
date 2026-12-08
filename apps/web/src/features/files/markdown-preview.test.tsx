import { createCodeHighlighter } from "@sigo/code-view";
import { createCodeViewJsEngine } from "@sigo/code-view/js-engine";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import { MarkdownPreview } from "./markdown-preview.tsx";
import type { SyntaxHighlightClient } from "./syntax-highlight-client.ts";

function createTestHighlightClient(): SyntaxHighlightClient {
  const highlighter = createCodeHighlighter({ engine: createCodeViewJsEngine });
  return {
    async highlight(code, pathOrLang) {
      const res = await highlighter.tokenize(code, pathOrLang);
      return {
        tokens: res.degraded ? null : res.lines,
        state: res.degraded ? "degraded" : "ready",
        language: res.language,
      };
    },
    dispose() {
      highlighter.dispose();
    },
  };
}

describe("MarkdownPreview", () => {
  test("renders CommonMark and GFM content with natural wrapping and inline code chips", () => {
    const md = [
      "# Glossary",
      "",
      "Canonical product vocabulary.",
      "",
      "## Environment",
      "",
      "Use `Environment` in API concepts and **Computer** in UI.",
      "",
      "- My computers",
      "- This computer",
      "",
      "| Term | Label |",
      "| --- | --- |",
      "| Environment | ~~Host~~ Computer |",
    ].join("\n");

    const { container } = render(
      <MarkdownPreview
        path="GLOSSARY.md"
        text={md}
        highlightClient={createTestHighlightClient()}
      />,
    );

    const region = screen.getByRole("region", { name: "File content" });
    expect(region.getAttribute("data-wrap")).toBe("wrap");
    expect(screen.getByRole("heading", { level: 1, name: "Glossary" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "Environment" })).toBeTruthy();
    expect(screen.getByText("Environment", { selector: "code" })).toBeTruthy();
    expect(container.querySelector("del")?.textContent).toBe("Host");
    expect(container.querySelector("table")).toBeTruthy();
  });

  test("NEVER renders raw HTML tags or executable attributes (XSS defense)", () => {
    const hostile = [
      "# Safe Heading",
      "",
      "<script>window.__mdXss = true;</script>",
      '<img src="x" onerror="window.__mdXss = true" />',
      '<iframe src="https://evil.example"></iframe>',
      '<div onclick="alert(1)">raw html block</div>',
      "",
      "[click bad](javascript:alert(1))",
      "[click data](data:text/html,<script>alert(1)</script>)",
      "[escape root](../../../etc/passwd)",
    ].join("\n");

    const { container } = render(
      <MarkdownPreview
        path="docs/test.md"
        text={hostile}
        highlightClient={createTestHighlightClient()}
      />,
    );

    expect(screen.getByRole("heading", { level: 1, name: "Safe Heading" })).toBeTruthy();
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("iframe")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("[onclick]")).toBeNull();
    expect(container.querySelector("[onerror]")).toBeNull();
    expect(container.querySelector('a[href^="javascript:"]')).toBeNull();
    expect(container.querySelector('a[href^="data:"]')).toBeNull();
    expect(container.querySelector('a[href*="etc/passwd"]')).toBeNull();
    // Unsafe links stay readable as plain text without an anchor href.
    expect(screen.getByText("click bad").tagName).toBe("SPAN");
    expect(screen.getByText("escape root").tagName).toBe("SPAN");
  });

  test("opens relative repository links in Peek via onOpenFileLink", () => {
    const onOpenFileLink = vi.fn();
    const md = "See [Domain Model](../domain-model.md) and [ADR 38](./0038.md#protocol).";

    render(
      <MarkdownPreview
        path="docs/adr/0039.md"
        text={md}
        onOpenFileLink={onOpenFileLink}
        highlightClient={createTestHighlightClient()}
      />,
    );

    fireEvent.click(screen.getByRole("link", { name: "Domain Model" }));
    expect(onOpenFileLink).toHaveBeenCalledWith("docs/domain-model.md");

    fireEvent.click(screen.getByRole("link", { name: "ADR 38" }));
    expect(onOpenFileLink).toHaveBeenCalledWith("docs/adr/0038.md");
  });

  test("highlights fenced code blocks with the shared highlighter and horizontal scroll", async () => {
    const client = createTestHighlightClient();
    const md = ["# Code Sample", "", "```ts", "export const answer = 42;", "```"].join("\n");

    try {
      const { container } = render(
        <MarkdownPreview path="README.md" text={md} highlightClient={client} />,
      );

      // Plain text is visible immediately on frame 0 before async highlighting resolves.
      expect(container.textContent).toContain("export const answer = 42;");

      const codeBlock = container.querySelector('[data-slot="markdown-code-block"]');
      expect(codeBlock).toBeTruthy();
      expect(codeBlock?.getAttribute("data-wrap")).toBe("nowrap");

      await waitFor(() => {
        expect(codeBlock?.getAttribute("data-highlight-state")).toBe("ready");
      });

      const keywordToken = codeBlock?.querySelector('[data-syntax="keyword"]');
      expect(keywordToken).toBeTruthy();
      const numberToken = codeBlock?.querySelector('[data-syntax="number"]');
      expect(numberToken?.textContent).toBe("42");
    } finally {
      client.dispose();
    }
  });
});
