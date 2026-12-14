import { createCollabExtensions, proseMirrorJsonToMarkdown } from "@sigo/collab/schema";
import type { WorkspaceDocumentListItem } from "@sigo/documents/contract";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DocumentBlockHandle } from "./document-block-handle.tsx";
import { DocumentEditorHeader } from "./document-editor-header.tsx";

function createSampleDocument(): WorkspaceDocumentListItem {
  return {
    id: "019b0000-0000-7000-8000-000000000001",
    shortId: "000000000001",
    parentId: null,
    sortKey: "a0",
    projectId: null,
    title: "Runbook",
    icon: null,
    createdBy: "acc-1",
    lastEditedBy: "acc-1",
    lastEditedAt: 1_700_000_000_000,
    deletedAt: null,
    deletedBy: null,
    deletedByName: null,
    deleteRootId: null,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
  };
}

describe("DocumentBlockHandle and Copy as Markdown", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("hides the left-gutter block handle when read-only", () => {
    const host = document.createElement("div");
    const editor = new Editor({
      element: host,
      editable: false,
      extensions: createCollabExtensions(),
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            attrs: { blockId: "ro-1" },
            content: [{ type: "text", text: "Read only text" }],
          },
        ],
      },
    });
    const containerRef = { current: host };
    try {
      const { container } = render(
        <DocumentBlockHandle editor={editor} containerRef={containerRef} readOnly={true} />,
      );
      expect(container.querySelector('[data-slot="document-block-handle"]')).toBeNull();
    } finally {
      editor.destroy();
    }
  });

  it("reveals + and six-dot handle on hover, inserts block via +, and runs Turn into / Duplicate / Delete from the block menu", async () => {
    const containerEl = document.createElement("div");
    document.body.append(containerEl);
    const editorHost = document.createElement("div");
    containerEl.append(editorHost);

    const editor = new Editor({
      element: editorHost,
      editable: true,
      extensions: createCollabExtensions(),
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            attrs: { blockId: "block-a" },
            content: [{ type: "text", text: "First block" }],
          },
          {
            type: "paragraph",
            attrs: { blockId: "block-b" },
            content: [{ type: "text", text: "Second block" }],
          },
        ],
      },
    });

    // Stub block DOM rects so jsdom hover hit-testing resolves the first block cleanly.
    const firstDom = editor.view.nodeDOM(0) as HTMLElement;
    const secondDom = editor.view.nodeDOM(editor.state.doc.child(0).nodeSize) as HTMLElement;
    vi.spyOn(containerEl, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 700, 200));
    vi.spyOn(firstDom, "getBoundingClientRect").mockReturnValue(new DOMRect(44, 10, 600, 28));
    vi.spyOn(secondDom, "getBoundingClientRect").mockReturnValue(new DOMRect(44, 48, 600, 28));

    try {
      render(
        <DocumentBlockHandle
          editor={editor}
          containerRef={{ current: containerEl }}
          readOnly={false}
        />,
      );

      // Hover over the first block.
      fireEvent.mouseMove(containerEl, { clientX: 120, clientY: 20 });

      const addButton = await screen.findByRole("button", { name: "Add block below" });
      const dragHandle = screen.getByRole("button", {
        name: "Drag to reorder or click for block menu",
      });
      expect(addButton).toBeVisible();
      expect(dragHandle).toBeVisible();

      // Clicking `+` inserts an empty paragraph below block-a.
      fireEvent.click(addButton);
      expect(editor.state.doc.childCount).toBe(3);
      expect(editor.state.doc.child(1).textContent).toBe("");

      // Click the six-dot handle to open the block menu on block-a.
      fireEvent.click(dragHandle);
      const blockMenu = await screen.findByRole("menu", { name: "Block actions" });
      expect(blockMenu).toBeVisible();

      // Open "Turn into" and convert block-a into a Callout.
      fireEvent.click(screen.getByRole("menuitem", { name: "Turn into" }));
      const turnIntoMenu = await screen.findByRole("menu", { name: "Turn into" });
      expect(turnIntoMenu).toBeVisible();
      fireEvent.click(screen.getByRole("menuitem", { name: "Callout" }));
      expect(editor.state.doc.child(0).type.name).toBe("callout");
      expect(editor.state.doc.child(0).textContent).toBe("First block");

      // Re-open menu and Duplicate -> new block right below gets a fresh blockId.
      fireEvent.click(dragHandle);
      fireEvent.click(await screen.findByRole("menuitem", { name: "Duplicate" }));
      expect(editor.state.doc.childCount).toBe(4);
      expect(editor.state.doc.child(1).type.name).toBe("callout");
      expect(editor.state.doc.child(1).attrs["blockId"]).toBeTruthy();
      expect(editor.state.doc.child(1).attrs["blockId"]).not.toBe(
        editor.state.doc.child(0).attrs["blockId"],
      );

      // Re-open menu and Delete -> removes block-a cleanly.
      fireEvent.click(dragHandle);
      fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
      expect(editor.state.doc.childCount).toBe(3);
    } finally {
      editor.destroy();
      containerEl.remove();
    }
  });

  it("copies exact derived GFM Markdown from DocumentEditorHeader and shows Copied confirmation", async () => {
    const editor = new Editor({
      extensions: createCollabExtensions(),
      content: {
        type: "doc",
        content: [
          {
            type: "heading",
            attrs: { level: 2, blockId: "h-1" },
            content: [{ type: "text", text: "Overview" }],
          },
          {
            type: "callout",
            attrs: { variant: "NOTE", blockId: "c-1" },
            content: [
              {
                type: "paragraph",
                attrs: { blockId: "c-p-1" },
                content: [{ type: "text", text: "Check metrics first." }],
              },
            ],
          },
        ],
      },
    });
    const expectedMarkdown = proseMirrorJsonToMarkdown(editor.getJSON());
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const doc = createSampleDocument();
    try {
      render(
        <DocumentEditorHeader
          document={doc}
          breadcrumb={[doc]}
          members={[]}
          remotePresence={[]}
          readOnly={false}
          now={1_700_000_060_000}
          onSelectDocument={() => undefined}
          getMarkdown={() => proseMirrorJsonToMarkdown(editor.getJSON())}
        />,
      );

      const copyButton = screen.getByRole("button", { name: "Copy as Markdown" });
      fireEvent.click(copyButton);

      await waitFor(() => {
        expect(writeText).toHaveBeenCalledWith(expectedMarkdown);
      });
      expect(await screen.findByText("Copied")).toBeVisible();
    } finally {
      editor.destroy();
    }
  });
});
