import { createCodeHighlighter } from "@sigo/code-view";
import { createCodeViewJsEngine } from "@sigo/code-view/js-engine";
import type { FilesFileReadMeta } from "@sigo/files/contract";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { FilePeekSheet } from "./file-peek-view.tsx";
import type { FileReadViewState } from "./file-read-query.ts";
import type { SyntaxHighlightClient, SyntaxHighlightOutcome } from "./syntax-highlight-client.ts";

function makeMeta(overrides: Partial<FilesFileReadMeta> = {}): FilesFileReadMeta {
  return {
    root: "r1",
    path: "apps/web/src/features/workbench/workbench-layout.tsx",
    size: 1200,
    kind: "text",
    mime: "text/plain",
    lineCount: 2,
    totalLineCount: 2,
    truncated: false,
    gitState: null,
    revision: 1,
    mtimeMs: 1_700_000_000_000,
    sensitive: false,
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("FilePeekSheet", () => {
  test("renders text file state with header, plain lines, Open as pane, and footer info", () => {
    const meta = makeMeta();
    const state: FileReadViewState = {
      status: "ready",
      meta,
      document: {
        meta,
        text: "const a = 1;\nconst b = 2;\n",
        lines: ["const a = 1;", "const b = 2;"],
        bytes: new TextEncoder().encode("const a = 1;\nconst b = 2;\n"),
        readAt: 1_700_000_000_000,
        gone: false,
      },
      error: undefined,
    };

    render(
      <FilePeekSheet
        path={meta.path}
        rootName="sigo"
        readState={state}
        isRemoteComputer={false}
        onClose={() => undefined}
      />,
    );

    expect(screen.getByRole("dialog", { name: "workbench-layout.tsx peek" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "workbench-layout.tsx" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Open as pane/ })).toBeTruthy();
    expect(screen.getByRole("region", { name: "File content" })).toBeTruthy();
    expect(screen.getByText("const a = 1;")).toBeTruthy();
    expect(screen.getByText("TypeScript JSX · 2 lines")).toBeTruthy();
  });

  test("renders loading skeleton state immediately from header and first metadata frame", () => {
    const state: FileReadViewState = {
      status: "loading",
      meta: undefined,
      document: undefined,
      error: undefined,
    };
    render(
      <FilePeekSheet
        path="apps/web/src/ui/pane-frame.tsx"
        rootName="sigo"
        readState={state}
        computerName="MacBook Pro"
        isRemoteComputer={false}
        onClose={() => undefined}
      />,
    );

    expect(screen.getByRole("status", { name: "Reading file from the computer" })).toBeTruthy();
    expect(screen.getByText("Reading from MacBook Pro")).toBeTruthy();
  });

  test("renders oversized text notice with line counts", () => {
    const meta = makeMeta({
      path: "tooling/fixtures/core-history.log",
      size: 6_400_000,
      lineCount: 2_000,
      totalLineCount: 48_210,
      truncated: true,
    });
    const state: FileReadViewState = {
      status: "ready",
      meta,
      document: {
        meta,
        text: "log line 1\n",
        lines: ["log line 1"],
        bytes: new TextEncoder().encode("log line 1\n"),
        readAt: 1_700_000_000_000,
        gone: false,
      },
      error: undefined,
    };

    render(
      <FilePeekSheet
        path={meta.path}
        rootName="sigo"
        readState={state}
        isRemoteComputer={false}
        onClose={() => undefined}
      />,
    );

    expect(screen.getByText("Large file. Showing the first 2,000 of 48,210 lines.")).toBeTruthy();
    expect(screen.getByText("Open in editor to see all")).toBeTruthy();
    expect(screen.getByText("Plain text · 6.1 MB")).toBeTruthy();
  });

  test("renders binary metadata-only view and hides Open as pane button", () => {
    const meta = makeMeta({
      path: "tooling/fixtures/core-history.sqlite",
      size: 2_516_582,
      kind: "binary",
      mime: "application/x-sqlite3",
      lineCount: null,
      totalLineCount: null,
    });
    const state: FileReadViewState = {
      status: "ready",
      meta,
      document: {
        meta,
        text: null,
        lines: null,
        bytes: new Uint8Array(0),
        readAt: 1_700_000_000_000,
        gone: false,
      },
      error: undefined,
    };

    render(
      <FilePeekSheet
        path={meta.path}
        rootName="sigo"
        readState={state}
        isRemoteComputer={false}
        onClose={() => undefined}
      />,
    );

    expect(screen.getByText("Binary file, no preview")).toBeTruthy();
    expect(screen.getByText("core-history.sqlite · 2.4 MB")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Open as pane/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Reveal in Finder" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy path" })).toBeTruthy();
  });

  test("renders deleted (gone) file with strikethrough heading, notice strip, and no Open as pane button", () => {
    const meta = makeMeta({
      path: "apps/web/src/ui/pane-legacy.tsx",
      lineCount: 1,
      totalLineCount: 1,
    });
    const state: FileReadViewState = {
      status: "gone",
      meta,
      document: {
        meta,
        text: "export const legacy = true;\n",
        lines: ["export const legacy = true;"],
        bytes: new TextEncoder().encode("export const legacy = true;\n"),
        readAt: 1_700_000_000_000,
        gone: true,
        deletedAt: 1_700_000_000_000,
      },
      error: undefined,
    };

    render(
      <FilePeekSheet
        path={meta.path}
        rootName="sigo"
        readState={state}
        isRemoteComputer={false}
        onClose={() => undefined}
        nowMs={1_700_000_120_000}
      />,
    );

    const heading = screen.getByRole("heading", { name: "pane-legacy.tsx" });
    expect(heading.getAttribute("data-gone")).toBe("true");
    expect(screen.getByText("This file was deleted. Showing the last version read.")).toBeTruthy();
    expect(screen.getByText("2 min ago")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Open as pane/ })).toBeNull();
    expect(screen.getByText("export const legacy = true;")).toBeTruthy();
  });

  test("renders SVG strictly as <img> via object URL and never inlines SVG markup", () => {
    const createUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:sigo-test-svg");
    const revokeUrl = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);

    const svgBytes = new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>window.__xss=1</script><circle cx="5" cy="5" r="4"/></svg>',
    );
    const meta = makeMeta({
      path: "assets/logo.svg",
      kind: "image",
      mime: "image/svg+xml",
      size: svgBytes.byteLength,
      lineCount: null,
      totalLineCount: null,
    });
    const state: FileReadViewState = {
      status: "ready",
      meta,
      document: {
        meta,
        text: null,
        lines: null,
        bytes: svgBytes,
        readAt: 1_700_000_000_000,
        gone: false,
      },
      error: undefined,
    };

    const { container, unmount } = render(
      <FilePeekSheet
        path={meta.path}
        rootName="sigo"
        readState={state}
        isRemoteComputer={false}
        onClose={() => undefined}
      />,
    );

    const img = screen.getByRole("img", { name: "Preview of logo.svg" });
    expect(img.tagName).toBe("IMG");
    expect(img.getAttribute("src")).toBe("blob:sigo-test-svg");
    expect(container.querySelector("script")).toBeNull();
    expect(createUrl).toHaveBeenCalledTimes(1);

    unmount();
    expect(revokeUrl).toHaveBeenCalledWith("blob:sigo-test-svg");
  });

  test("paints plain text on first frame and swaps in syntax tokens asynchronously", async () => {
    const highlighter = createCodeHighlighter({ engine: createCodeViewJsEngine });
    let resolveHighlight: ((outcome: SyntaxHighlightOutcome) => void) | undefined;
    const deferredClient: SyntaxHighlightClient = {
      highlight() {
        return new Promise<SyntaxHighlightOutcome>((resolve) => {
          resolveHighlight = resolve;
        });
      },
      dispose() {
        highlighter.dispose();
      },
    };

    const source = "export const count = 42;\n";
    const meta = makeMeta({ lineCount: 1, totalLineCount: 1 });
    const state: FileReadViewState = {
      status: "ready",
      meta,
      document: {
        meta,
        text: source,
        lines: ["export const count = 42;"],
        bytes: new TextEncoder().encode(source),
        readAt: 1_700_000_000_000,
        gone: false,
      },
      error: undefined,
    };

    try {
      const { container } = render(
        <FilePeekSheet
          path={meta.path}
          rootName="sigo"
          readState={state}
          isRemoteComputer={false}
          highlightClient={deferredClient}
          onClose={() => undefined}
        />,
      );

      // Frame 0: plain text is immediately rendered before the worker finishes.
      const codeRegion = screen.getByRole("region", { name: "File content" });
      expect(codeRegion.getAttribute("data-highlight-state")).toBe("plain");
      expect(codeRegion.getAttribute("data-wrap")).toBe("nowrap");
      expect(codeRegion.textContent).toContain("export const count = 42;");

      const tokenized = await highlighter.tokenize(source, meta.path);
      resolveHighlight?.({
        tokens: tokenized.lines,
        state: "ready",
        language: tokenized.language,
      });

      await waitFor(() => {
        expect(codeRegion.getAttribute("data-highlight-state")).toBe("ready");
      });
      expect(container.querySelector('[data-syntax="keyword"]')?.textContent).toBe("export");
      expect(container.querySelector('[data-syntax="number"]')?.textContent).toBe("42");
    } finally {
      highlighter.dispose();
    }
  });

  test("renders Markdown Preview by default with Preview | Source toggle and relative link handling", async () => {
    const highlighter = createCodeHighlighter({ engine: createCodeViewJsEngine });
    const client: SyntaxHighlightClient = {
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
    const onOpenFileLink = vi.fn();
    const md = "# Glossary\n\nSee [Domain Model](docs/domain-model.md).\n";
    const meta = makeMeta({
      path: "GLOSSARY.md",
      lineCount: 3,
      totalLineCount: 3,
    });
    const state: FileReadViewState = {
      status: "ready",
      meta,
      document: {
        meta,
        text: md,
        lines: ["# Glossary", "", "See [Domain Model](docs/domain-model.md)."],
        bytes: new TextEncoder().encode(md),
        readAt: 1_700_000_000_000,
        gone: false,
      },
      error: undefined,
    };

    try {
      render(
        <FilePeekSheet
          path={meta.path}
          rootName="sigo"
          readState={state}
          isRemoteComputer={false}
          highlightClient={client}
          onOpenFileLink={onOpenFileLink}
          onClose={() => undefined}
        />,
      );

      const tablist = screen.getByRole("tablist", { name: "File view" });
      const previewTab = screen.getByRole("tab", { name: "Preview" });
      const sourceTab = screen.getByRole("tab", { name: "Source" });
      expect(tablist).toBeTruthy();
      expect(previewTab.getAttribute("aria-selected")).toBe("true");
      expect(sourceTab.getAttribute("aria-selected")).toBe("false");
      expect(screen.getByRole("heading", { level: 1, name: "Glossary" })).toBeTruthy();

      fireEvent.click(screen.getByRole("link", { name: "Domain Model" }));
      expect(onOpenFileLink).toHaveBeenCalledWith("docs/domain-model.md");

      // Switch to Source view -> virtualized syntax-highlighted Markdown source.
      fireEvent.click(sourceTab);
      expect(sourceTab.getAttribute("aria-selected")).toBe("true");
      expect(previewTab.getAttribute("aria-selected")).toBe("false");
      const region = screen.getByRole("region", { name: "File content" });
      expect(region.getAttribute("data-wrap")).toBe("nowrap");
      expect(region.textContent).toContain("# Glossary");

      await waitFor(() => {
        expect(region.getAttribute("data-highlight-state")).toBe("ready");
      });
    } finally {
      highlighter.dispose();
    }
  });
});
