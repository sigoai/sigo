import {
  InputRule,
  mergeAttributes,
  Node,
  type JSONContent,
  type MarkdownParseHelpers,
  type MarkdownRendererHelpers,
  type MarkdownToken,
  type Node as TiptapNode,
} from "@tiptap/core";

// GitHub-alert Callout block (`> [!NOTE]` .. `> [!CAUTION]`) for the shared collaboration schema (ADR-0069).

export const COLLAB_CALLOUT_VARIANTS = ["NOTE", "TIP", "IMPORTANT", "WARNING", "CAUTION"] as const;

export type CollabCalloutVariant = (typeof COLLAB_CALLOUT_VARIANTS)[number];

const VARIANT_SET = new Set<string>(COLLAB_CALLOUT_VARIANTS);

export function normalizeCalloutVariant(value: unknown): CollabCalloutVariant {
  if (typeof value === "string") {
    const upper = value.trim().toUpperCase();
    if (VARIANT_SET.has(upper)) {
      return upper as CollabCalloutVariant;
    }
  }
  return "NOTE";
}

interface MinimalHtmlElement {
  getAttribute(name: string): string | null;
  readonly classList: { contains(token: string): boolean };
}

function variantFromElement(element: MinimalHtmlElement): CollabCalloutVariant {
  const attr = element.getAttribute("data-callout-variant");
  if (attr) return normalizeCalloutVariant(attr);
  for (const variant of COLLAB_CALLOUT_VARIANTS) {
    if (element.classList.contains(`markdown-alert-${variant.toLowerCase()}`)) {
      return variant;
    }
  }
  return "NOTE";
}

const ALERT_START_RE = /^ {0,3}> ?\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\r?\n|$)/i;
const QUOTE_LINE_RE = /^ {0,3}> ?/;
const ALERT_BLOCK_RE =
  /^( {0,3}> ?\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\r?\n|$)(?: {0,3}>.*(?:\r?\n|$))*)/i;
const ALERT_INPUT_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s$/i;

function renderCalloutChildren(
  content: readonly JSONContent[],
  h: MarkdownRendererHelpers,
): string {
  const renderedBlocks: string[] = [];
  content.forEach((child, index) => {
    const rendered = h.renderChild ? h.renderChild(child, index) : h.renderChildren([child]);
    const prefixed = rendered
      .split("\n")
      .map((line) => (line.trim() === "" ? ">" : `> ${line}`))
      .join("\n");
    renderedBlocks.push(prefixed);
  });
  return renderedBlocks.join("\n>\n");
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    callout: {
      setCallout: (attributes?: { variant?: CollabCalloutVariant }) => ReturnType;
      toggleCallout: (attributes?: { variant?: CollabCalloutVariant }) => ReturnType;
      unsetCallout: () => ReturnType;
      setCalloutVariant: (variant: CollabCalloutVariant) => ReturnType;
    };
  }
}

export interface CalloutOptions {
  readonly HTMLAttributes: Record<string, unknown>;
}

export const Callout: TiptapNode<CalloutOptions> = Node.create<CalloutOptions>({
  name: "callout",
  group: "block",
  content: "block+",
  defining: true,

  addOptions() {
    return { HTMLAttributes: {} };
  },

  addAttributes() {
    return {
      variant: {
        default: "NOTE",
        parseHTML: (element: MinimalHtmlElement) => variantFromElement(element),
        renderHTML: (attributes: Record<string, unknown>) => ({
          "data-callout-variant": normalizeCalloutVariant(attributes["variant"]),
        }),
      },
    };
  },

  parseHTML() {
    return [
      { tag: 'div[data-type="callout"]' },
      { tag: "div.markdown-alert" },
      { tag: "aside[data-callout-variant]" },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, {
        "data-type": "callout",
      }),
      0,
    ];
  },

  markdownTokenName: "callout",

  markdownTokenizer: {
    name: "callout",
    level: "block",
    start(src: string): number {
      const match = /(?:^|\n) {0,3}> ?\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/i.exec(src);
      if (!match || match.index === undefined) return -1;
      return match[0].startsWith("\n") ? match.index + 1 : match.index;
    },
    tokenize(src, _tokens, helper) {
      const match = ALERT_BLOCK_RE.exec(src);
      if (!match) return undefined;
      const raw = match[0];
      const variant = normalizeCalloutVariant(match[2]);
      const headerMatch = ALERT_START_RE.exec(raw);
      const rest = headerMatch ? raw.slice(headerMatch[0].length) : "";
      const bodySrc = rest
        .split(/\r?\n/)
        .map((line) => line.replace(QUOTE_LINE_RE, ""))
        .join("\n")
        .trim();
      const innerTokens = bodySrc.length > 0 ? helper.blockTokens(bodySrc) : [];
      return {
        type: "callout",
        raw,
        variant,
        tokens: innerTokens,
      };
    },
  },

  parseMarkdown(token: MarkdownToken, helpers: MarkdownParseHelpers): JSONContent {
    const rawVariant = (token as MarkdownToken & { variant?: unknown }).variant;
    const variant = normalizeCalloutVariant(rawVariant);
    const parseBlockChildren = helpers.parseBlockChildren ?? helpers.parseChildren;
    const children =
      token.tokens && token.tokens.length > 0
        ? parseBlockChildren(token.tokens)
        : [{ type: "paragraph" }];
    return helpers.createNode(
      "callout",
      { variant },
      children.length > 0 ? children : [{ type: "paragraph" }],
    );
  },

  renderMarkdown(node: JSONContent, h: MarkdownRendererHelpers): string {
    const variant = normalizeCalloutVariant(node.attrs?.["variant"]);
    const content = node.content ?? [];
    const body = renderCalloutChildren(content, h);
    if (!body) return `> [!${variant}]`;
    return `> [!${variant}]\n${body}`;
  },

  addCommands() {
    return {
      setCallout:
        (attributes) =>
        ({ commands }) =>
          commands.wrapIn(this.name, {
            variant: normalizeCalloutVariant(attributes?.variant),
          }),
      toggleCallout:
        (attributes) =>
        ({ commands }) =>
          commands.toggleWrap(this.name, {
            variant: normalizeCalloutVariant(attributes?.variant),
          }),
      unsetCallout:
        () =>
        ({ commands }) =>
          commands.lift(this.name),
      setCalloutVariant:
        (variant) =>
        ({ commands }) =>
          commands.updateAttributes(this.name, {
            variant: normalizeCalloutVariant(variant),
          }),
    };
  },

  addKeyboardShortcuts() {
    return {
      Enter: () => {
        const { selection } = this.editor.state;
        if (!selection.empty) return false;
        const { $from } = selection;
        if ($from.parent.type.name !== "paragraph" || $from.parent.content.size > 0) return false;
        const parentDepth = $from.depth - 1;
        if (parentDepth < 1 || $from.node(parentDepth).type !== this.type) return false;
        const calloutNode = $from.node(parentDepth);
        // Pressing Enter on an empty trailing paragraph exits the callout cleanly.
        if (calloutNode.childCount > 1 && $from.index(parentDepth) === calloutNode.childCount - 1) {
          return this.editor.commands.lift(this.name);
        }
        return false;
      },
      Backspace: () => {
        const { selection } = this.editor.state;
        if (!selection.empty) return false;
        const { $from } = selection;
        if ($from.parentOffset !== 0) return false;
        const parentDepth = $from.depth - 1;
        if (parentDepth < 1 || $from.node(parentDepth).type !== this.type) return false;
        if ($from.index(parentDepth) > 0 || $from.parent.content.size === 0) {
          return this.editor.commands.lift(this.name);
        }
        return false;
      },
    };
  },

  addInputRules() {
    return [
      new InputRule({
        find: ALERT_INPUT_RE,
        handler: ({ state, range, match }) => {
          const { $from } = state.selection;
          let blockquoteDepth = -1;
          for (let depth = $from.depth; depth > 0; depth -= 1) {
            if ($from.node(depth).type.name === "blockquote") {
              blockquoteDepth = depth;
              break;
            }
          }
          if (blockquoteDepth < 0) return null;
          const variant = normalizeCalloutVariant(match[1]);
          const quotePos = $from.before(blockquoteDepth);
          const quoteNode = $from.node(blockquoteDepth);
          const tr = state.tr.delete(range.from, range.to);
          tr.setNodeMarkup(quotePos, this.type, {
            ...quoteNode.attrs,
            variant,
          });
          return;
        },
      }),
    ];
  },
});
