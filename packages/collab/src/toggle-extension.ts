import {
  mergeAttributes,
  Node,
  type JSONContent,
  type MarkdownParseHelpers,
  type MarkdownRendererHelpers,
  type MarkdownToken,
  type Node as TiptapNode,
} from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";

// Collapsible Toggle block (`<details><summary>...</summary>...</details>`) for the shared collaboration schema (ADR-0069).
// Open/collapsed UI state lives in the view layer so read-only Guests can expand toggles without mutating Yjs
// and GFM `<details>` round-trips losslessly.

const DETAILS_OPEN_TAG_RE = /^ {0,3}<details(?:\s[^>]*)?>/i;
const DETAILS_TAG_RE = /<(\/?)details(?:\s[^>]*)?>/gi;
const SUMMARY_RE = /^\s*<summary(?:\s[^>]*)?>([\s\S]*?)<\/summary>/i;

function matchBalancedDetailsBlock(src: string): {
  readonly raw: string;
  readonly inner: string;
} | null {
  const openMatch = DETAILS_OPEN_TAG_RE.exec(src);
  if (!openMatch) return null;
  DETAILS_TAG_RE.lastIndex = openMatch[0].length;
  let depth = 1;
  while (depth > 0) {
    const tagMatch = DETAILS_TAG_RE.exec(src);
    if (!tagMatch) return null;
    if (tagMatch[1] === "/") {
      depth -= 1;
      if (depth === 0) {
        const inner = src.slice(openMatch[0].length, tagMatch.index);
        let end = tagMatch.index + tagMatch[0].length;
        const trailing = /^[ \t]*(?:\r?\n|$)/.exec(src.slice(end));
        if (trailing) end += trailing[0].length;
        return { raw: src.slice(0, end), inner };
      }
    } else {
      depth += 1;
    }
  }
  return null;
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    toggle: {
      insertToggle: () => ReturnType;
      unsetToggle: () => ReturnType;
    };
  }
}

export interface ToggleSummaryOptions {
  readonly HTMLAttributes: Record<string, unknown>;
}

export const ToggleSummary: TiptapNode<ToggleSummaryOptions> = Node.create<ToggleSummaryOptions>({
  name: "toggleSummary",
  content: "inline*",
  defining: true,
  isolating: true,

  addOptions() {
    return { HTMLAttributes: {} };
  },

  parseHTML() {
    return [{ tag: "summary" }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["summary", mergeAttributes(this.options.HTMLAttributes, HTMLAttributes), 0];
  },

  addKeyboardShortcuts() {
    return {
      Enter: () => {
        const { state, view } = this.editor;
        const { $from } = state.selection;
        if ($from.parent.type !== this.type) return false;
        const toggleDepth = $from.depth - 1;
        if (toggleDepth < 1 || $from.node(toggleDepth).type.name !== "toggle") return false;
        const summaryAfter = $from.after();
        const target = TextSelection.near(state.doc.resolve(summaryAfter + 1));
        view.dispatch(state.tr.setSelection(target).scrollIntoView());
        return true;
      },
      Backspace: () => {
        const { state } = this.editor;
        const { selection } = state;
        if (!selection.empty) return false;
        const { $from } = selection;
        if ($from.parent.type !== this.type || $from.parentOffset !== 0) return false;
        if ($from.parent.content.size > 0) return false;
        const toggleDepth = $from.depth - 1;
        if (toggleDepth < 1) return false;
        const toggleNode = $from.node(toggleDepth);
        if (toggleNode.type.name !== "toggle") return false;
        // Convert empty toggle back to an empty paragraph when body is empty.
        if (
          toggleNode.childCount === 2 &&
          toggleNode.child(1).type.name === "paragraph" &&
          toggleNode.child(1).content.size === 0
        ) {
          return this.editor.commands.unsetToggle();
        }
        return false;
      },
    };
  },
});

export interface ToggleOptions {
  readonly HTMLAttributes: Record<string, unknown>;
}

interface ToggleMarkdownToken extends MarkdownToken {
  readonly summaryTokens?: MarkdownToken[];
  readonly bodyTokens?: MarkdownToken[];
}

export const Toggle: TiptapNode<ToggleOptions> = Node.create<ToggleOptions>({
  name: "toggle",
  group: "block",
  content: "toggleSummary block+",
  defining: true,
  isolating: true,

  addOptions() {
    return { HTMLAttributes: {} };
  },

  parseHTML() {
    return [{ tag: "details" }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "details",
      mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, {
        "data-type": "toggle",
      }),
      0,
    ];
  },

  markdownTokenName: "toggle",

  markdownTokenizer: {
    name: "toggle",
    level: "block",
    start(src: string): number {
      const match = /(?:^|\n) {0,3}<details(?:\s[^>]*)?>/i.exec(src);
      if (!match || match.index === undefined) return -1;
      return match[0].startsWith("\n") ? match.index + 1 : match.index;
    },
    tokenize(src, _tokens, helper) {
      const matched = matchBalancedDetailsBlock(src);
      if (!matched) return undefined;
      const summaryMatch = SUMMARY_RE.exec(matched.inner);
      const summaryRaw = summaryMatch ? (summaryMatch[1] ?? "").trim() : "";
      const bodyRaw = (
        summaryMatch ? matched.inner.slice(summaryMatch[0].length) : matched.inner
      ).trim();
      const summaryTokens = summaryRaw.length > 0 ? helper.inlineTokens(summaryRaw) : [];
      const bodyTokens = bodyRaw.length > 0 ? helper.blockTokens(bodyRaw) : [];
      return {
        type: "toggle",
        raw: matched.raw,
        summaryTokens,
        bodyTokens,
      };
    },
  },

  parseMarkdown(token: MarkdownToken, helpers: MarkdownParseHelpers): JSONContent {
    const toggleToken = token as ToggleMarkdownToken;
    const summaryInline =
      toggleToken.summaryTokens && toggleToken.summaryTokens.length > 0
        ? helpers.parseInline(toggleToken.summaryTokens)
        : [];
    const summaryNode: JSONContent =
      summaryInline.length > 0
        ? { type: "toggleSummary", content: summaryInline }
        : { type: "toggleSummary" };
    const parseBlockChildren = helpers.parseBlockChildren ?? helpers.parseChildren;
    const bodyNodes =
      toggleToken.bodyTokens && toggleToken.bodyTokens.length > 0
        ? parseBlockChildren(toggleToken.bodyTokens)
        : [{ type: "paragraph" }];
    return helpers.createNode("toggle", undefined, [
      summaryNode,
      ...(bodyNodes.length > 0 ? bodyNodes : [{ type: "paragraph" }]),
    ]);
  },

  renderMarkdown(node: JSONContent, h: MarkdownRendererHelpers): string {
    const children = node.content ?? [];
    const summaryNode = children.find((child) => child.type === "toggleSummary");
    const bodyNodes = children.filter((child) => child.type !== "toggleSummary");
    const summaryText = summaryNode?.content ? h.renderChildren(summaryNode.content).trim() : "";
    const bodyMarkdown =
      bodyNodes.length > 0
        ? bodyNodes
            .map((child, index) =>
              h.renderChild ? h.renderChild(child, index) : h.renderChildren([child]),
            )
            .filter((chunk) => chunk.trim().length > 0)
            .join("\n\n")
            .trim()
        : "";
    if (!bodyMarkdown) {
      return `<details>\n<summary>${summaryText}</summary>\n</details>`;
    }
    return `<details>\n<summary>${summaryText}</summary>\n\n${bodyMarkdown}\n</details>`;
  },

  addKeyboardShortcuts() {
    return {
      Enter: () => {
        const { state, view } = this.editor;
        const { selection } = state;
        if (!selection.empty) return false;
        const { $from } = selection;
        if ($from.parent.type.name !== "paragraph" || $from.parent.content.size > 0) return false;
        const toggleDepth = $from.depth - 1;
        if (toggleDepth < 1 || $from.node(toggleDepth).type !== this.type) return false;
        const toggleNode = $from.node(toggleDepth);
        // Pressing Enter on an empty trailing paragraph inside a toggle body exits the toggle.
        if (toggleNode.childCount > 2 && $from.index(toggleDepth) === toggleNode.childCount - 1) {
          const paragraphType = state.schema.nodes["paragraph"];
          if (!paragraphType) return false;
          const emptyFrom = $from.before();
          const emptyTo = $from.after();
          const toggleAfter = $from.after(toggleDepth);
          const tr = state.tr.delete(emptyFrom, emptyTo);
          const insertPos = tr.mapping.map(toggleAfter);
          tr.insert(insertPos, paragraphType.create());
          tr.setSelection(TextSelection.near(tr.doc.resolve(insertPos + 1))).scrollIntoView();
          view.dispatch(tr);
          return true;
        }
        return false;
      },
    };
  },

  addCommands() {
    return {
      insertToggle:
        () =>
        ({ state, dispatch }) => {
          const { $from } = state.selection;
          const toggleType = state.schema.nodes["toggle"];
          const summaryType = state.schema.nodes["toggleSummary"];
          const paragraphType = state.schema.nodes["paragraph"];
          if (!toggleType || !summaryType || !paragraphType) return false;
          const existingInline = $from.parent.isTextblock ? $from.parent.content : undefined;
          const summary = summaryType.create(null, existingInline);
          const body = paragraphType.create();
          const toggleNode = toggleType.create(null, [summary, body]);
          if (dispatch) {
            const from = $from.depth >= 1 ? $from.before($from.depth) : state.selection.from;
            const to = $from.depth >= 1 ? $from.after($from.depth) : state.selection.to;
            const tr = state.tr.replaceWith(from, to, toggleNode);
            // Place caret inside the toggleSummary textblock.
            const caretPos = Math.min(from + 2, tr.doc.content.size);
            tr.setSelection(TextSelection.near(tr.doc.resolve(caretPos))).scrollIntoView();
            dispatch(tr);
          }
          return true;
        },
      unsetToggle:
        () =>
        ({ state, dispatch }) => {
          const { $from } = state.selection;
          let toggleDepth = -1;
          for (let depth = $from.depth; depth > 0; depth -= 1) {
            if ($from.node(depth).type === this.type) {
              toggleDepth = depth;
              break;
            }
          }
          if (toggleDepth < 1) return false;
          const paragraphType = state.schema.nodes["paragraph"];
          if (!paragraphType) return false;
          const toggleNode = $from.node(toggleDepth);
          const summaryNode = toggleNode.firstChild;
          const summaryParagraph = paragraphType.create(null, summaryNode?.content);
          if (dispatch) {
            const from = $from.before(toggleDepth);
            const to = $from.after(toggleDepth);
            const tr = state.tr.replaceWith(from, to, summaryParagraph);
            tr.setSelection(TextSelection.near(tr.doc.resolve(from + 1))).scrollIntoView();
            dispatch(tr);
          }
          return true;
        },
    };
  },
});
