import type { AnyExtension, JSONContent, MarkdownRendererHelpers } from "@tiptap/core";
import {
  renderTableToMarkdown,
  Table,
  TableCell,
  TableHeader,
  TableRow,
} from "@tiptap/extension-table";
import { Plugin, PluginKey } from "@tiptap/pm/state";

// Shared GFM Table extensions (ADR-0069, Decision 0077):
// - Cells hold inline content only (enforced as a single `paragraph` per cell — no nested blocks).
// - Merged cells are forbidden (`colspan` and `rowspan` are locked to 1; merge/split commands disabled).
// - Lossless GFM pipe table Markdown round-trip.

function hasMergedCells(doc: {
  descendants: (
    fn: (node: { type: { name: string }; attrs: Record<string, unknown> }) => void,
  ) => void;
}): boolean {
  let merged = false;
  doc.descendants((node) => {
    if (node.type.name === "tableCell" || node.type.name === "tableHeader") {
      const colspan = node.attrs["colspan"];
      const rowspan = node.attrs["rowspan"];
      if ((colspan !== undefined && colspan !== 1) || (rowspan !== undefined && rowspan !== 1)) {
        merged = true;
      }
    }
  });
  return merged;
}

const noMergedCellsPluginKey = new PluginKey("sigoNoMergedTableCells");

export const SigoTable: AnyExtension = Table.extend({
  renderMarkdown(node: JSONContent, h: MarkdownRendererHelpers): string {
    return renderTableToMarkdown(node, h).trim();
  },

  addCommands() {
    const parentCommands = this.parent?.();
    return {
      ...parentCommands,
      mergeCells: () => () => false,
      splitCell: () => () => false,
      mergeOrSplit: () => () => false,
    };
  },

  addProseMirrorPlugins() {
    const parentPlugins = this.parent?.() ?? [];
    return [
      ...parentPlugins,
      new Plugin({
        key: noMergedCellsPluginKey,
        filterTransaction(tr) {
          if (!tr.docChanged) return true;
          if (tr.getMeta("y-sync$")) return true;
          return !hasMergedCells(tr.doc);
        },
      }),
    ];
  },
}).configure({
  resizable: false,
  renderWrapper: true,
});

export const SigoTableRow: AnyExtension = TableRow;

export const SigoTableHeader: AnyExtension = TableHeader.extend({
  content: "paragraph",

  addAttributes() {
    const parentAttrs = this.parent?.() ?? {};
    return {
      ...parentAttrs,
      colspan: {
        default: 1,
        parseHTML: () => 1,
        renderHTML: () => ({}),
      },
      rowspan: {
        default: 1,
        parseHTML: () => 1,
        renderHTML: () => ({}),
      },
    };
  },
});

export const SigoTableCell: AnyExtension = TableCell.extend({
  content: "paragraph",

  addAttributes() {
    const parentAttrs = this.parent?.() ?? {};
    return {
      ...parentAttrs,
      colspan: {
        default: 1,
        parseHTML: () => 1,
        renderHTML: () => ({}),
      },
      rowspan: {
        default: 1,
        parseHTML: () => 1,
        renderHTML: () => ({}),
      },
    };
  },
});

/** Creates the configured inline-only, unmerged GFM Table extension bundle. */
export function createCollabTableExtensions(): AnyExtension[] {
  return [SigoTable, SigoTableRow, SigoTableHeader, SigoTableCell];
}
