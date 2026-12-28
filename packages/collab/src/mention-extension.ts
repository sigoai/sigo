import {
  mergeAttributes,
  Node,
  type JSONContent,
  type MarkdownParseHelpers,
  type MarkdownToken,
  type Node as TiptapNode,
} from "@tiptap/core";
import { yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { z } from "zod";

// Shared inline atomic mention chip node (`mentionChip`) for the collaboration schema (ADR-0069, SIGO-799).
// Supports canonical Sigo GFM links and keeps Explainer metadata out of shared content:
// - Member: `[@Mei](sigo://member/<id>)`
// - Task: `[PAY-41 Safari pay button](sigo://task/<id>)`
// - Document: `[Checkout runbook](sigo://document/<id>)`
// - Project: `[Safari checkout](sigo://project/<id>)`
// - Explainer: `[Private Explainer](sigo://explainer/<id>)`

export const COLLAB_MENTION_KINDS = ["member", "task", "document", "project", "explainer"] as const;
export const PRIVATE_EXPLAINER_LABEL = "Private Explainer";

export type CollabMentionKind = (typeof COLLAB_MENTION_KINDS)[number];

export interface CollabMentionAttrs {
  readonly kind: CollabMentionKind;
  readonly targetId: string;
  readonly label: string;
}

export interface CollabMentionReference {
  readonly targetKind: CollabMentionKind;
  readonly targetId: string;
  readonly label: string;
  readonly excerpt: string;
}

const explainerIdSchema = z.uuid();
const MENTION_KIND_SET = new Set<string>(COLLAB_MENTION_KINDS);
const MENTION_URL_RE = /^sigo:\/\/(member|task|document|project|explainer)\/([^/\s?#]+)$/;
const MENTION_MARKDOWN_RE =
  /^\[((?:\\[[\]\\]|[^\]\n])*)\]\((sigo:\/\/(?:member|task|document|project|explainer)\/[^)\s]+)\)/;
const MENTION_START_RE =
  /\[(?:\\[[\]\\]|[^\]\n])*\]\(sigo:\/\/(?:member|task|document|project|explainer)\//;
const MAX_EXCERPT_CHARS = 160;

export function normalizeCollabMentionKind(value: unknown): CollabMentionKind {
  if (typeof value === "string") {
    const lower = value.trim().toLowerCase();
    if (MENTION_KIND_SET.has(lower)) {
      return lower as CollabMentionKind;
    }
  }
  return "document";
}

export function formatCollabMentionUrl(kind: CollabMentionKind, targetId: string): string {
  const id = encodeURIComponent(targetId).replace(/\(/g, "%28").replace(/\)/g, "%29");
  return `sigo://${kind}/${id}`;
}

export function parseCollabMentionUrl(
  href: string,
): { readonly kind: CollabMentionKind; readonly targetId: string } | null {
  const match = MENTION_URL_RE.exec(href.trim());
  if (!match) return null;
  const rawKind = match[1];
  const rawId = match[2];
  if (!rawKind || !rawId) return null;
  let targetId: string;
  try {
    targetId = decodeURIComponent(rawId);
  } catch {
    return null;
  }
  if (targetId.length === 0) return null;
  return { kind: normalizeCollabMentionKind(rawKind), targetId };
}

export function cleanMentionTargetId(kind: CollabMentionKind, targetId: string): string {
  return kind !== "explainer" || explainerIdSchema.safeParse(targetId).success ? targetId : "";
}

function escapeMentionLabel(label: string): string {
  return label.replace(/[\\[\]]/g, (ch) => `\\${ch}`);
}

function unescapeMentionLabel(raw: string): string {
  return raw.replace(/\\([\\[\]])/g, "$1");
}

/** What a mention reads as where its target cannot be looked up. */
export function mentionDisplayText(kind: CollabMentionKind, label: string): string {
  if (kind === "explainer") return PRIVATE_EXPLAINER_LABEL;
  const trimmed = label.trim();
  if (kind === "member") {
    if (trimmed.length === 0) return "@Member";
    return trimmed.startsWith("@") ? trimmed : `@${trimmed}`;
  }
  return trimmed.length > 0 ? trimmed : "Untitled";
}

function normalizeParsedLabel(kind: CollabMentionKind, rawLabel: string): string {
  if (kind === "explainer") return "";
  const unescaped = unescapeMentionLabel(rawLabel).trim();
  if (kind === "member" && unescaped.startsWith("@")) {
    return unescaped.slice(1).trim();
  }
  return unescaped;
}

interface MinimalHtmlElement {
  getAttribute(name: string): string | null;
  readonly textContent: string | null;
}

function readMentionAttrsFromElement(element: MinimalHtmlElement): CollabMentionAttrs {
  const href = element.getAttribute("href");
  const fromHref = href ? parseCollabMentionUrl(href) : null;
  const rawKind =
    fromHref?.kind === "explainer"
      ? fromHref.kind
      : (element.getAttribute("data-mention-kind") ?? fromHref?.kind);
  const kind = normalizeCollabMentionKind(rawKind);
  const targetId =
    fromHref?.kind === "explainer"
      ? fromHref.targetId
      : (element.getAttribute("data-mention-id") ?? fromHref?.targetId ?? "").trim();
  const rawLabel = element.getAttribute("data-mention-label") ?? element.textContent ?? "";
  const label = normalizeParsedLabel(kind, rawLabel);
  return { kind, targetId: cleanMentionTargetId(kind, targetId), label };
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    mentionChip: {
      insertMentionChip: (attributes: CollabMentionAttrs) => ReturnType;
    };
  }
}

export interface MentionChipOptions {
  readonly HTMLAttributes: Record<string, unknown>;
}

export const MentionChip: TiptapNode<MentionChipOptions> = Node.create<MentionChipOptions>({
  name: "mentionChip",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,

  addOptions() {
    return { HTMLAttributes: {} };
  },

  addAttributes() {
    return {
      conversionId: { default: null, rendered: false },
      kind: {
        default: "document",
        parseHTML: (element: MinimalHtmlElement) => readMentionAttrsFromElement(element).kind,
        renderHTML: (attributes: Record<string, unknown>) => ({
          "data-mention-kind": normalizeCollabMentionKind(attributes["kind"]),
        }),
      },
      targetId: {
        default: "",
        parseHTML: (element: MinimalHtmlElement) => readMentionAttrsFromElement(element).targetId,
        renderHTML: (attributes: Record<string, unknown>) => ({
          "data-mention-id": cleanMentionTargetId(
            normalizeCollabMentionKind(attributes["kind"]),
            typeof attributes["targetId"] === "string" ? attributes["targetId"] : "",
          ),
        }),
      },
      label: {
        default: "",
        parseHTML: (element: MinimalHtmlElement) => readMentionAttrsFromElement(element).label,
        renderHTML: (attributes: Record<string, unknown>) => ({
          "data-mention-label":
            normalizeCollabMentionKind(attributes["kind"]) === "explainer"
              ? PRIVATE_EXPLAINER_LABEL
              : typeof attributes["label"] === "string"
                ? attributes["label"]
                : "",
        }),
      },
    };
  },

  parseHTML() {
    return [
      { tag: 'span[data-type="mention-chip"]' },
      { tag: 'a[data-type="mention-chip"]' },
      {
        tag: 'a[href^="sigo://"]',
        getAttrs: (node) => {
          if (typeof node === "string") return false;
          const href = node.getAttribute("href");
          if (!href || !parseCollabMentionUrl(href)) return false;
          return {};
        },
      },
    ];
  },

  renderHTML({ node, HTMLAttributes }) {
    const kind = normalizeCollabMentionKind(node.attrs["kind"]);
    const label = typeof node.attrs["label"] === "string" ? node.attrs["label"] : "";
    return [
      "span",
      mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, {
        "data-type": "mention-chip",
      }),
      mentionDisplayText(kind, label),
    ];
  },

  renderText({ node }) {
    return normalizeCollabMentionKind(node.attrs["kind"]) === "explainer"
      ? PRIVATE_EXPLAINER_LABEL
      : "";
  },

  markdownTokenName: "mentionChip",

  markdownTokenizer: {
    name: "mentionChip",
    level: "inline",
    start(src: string): number {
      const match = MENTION_START_RE.exec(src);
      return match && match.index !== undefined ? match.index : -1;
    },
    tokenize(src: string) {
      const match = MENTION_MARKDOWN_RE.exec(src);
      if (!match) return undefined;
      const raw = match[0];
      const rawLabel = match[1] ?? "";
      const href = match[2] ?? "";
      const parsedUrl = parseCollabMentionUrl(href);
      if (!parsedUrl) return undefined;
      return {
        type: "mentionChip",
        raw,
        kind: parsedUrl.kind,
        targetId: parsedUrl.targetId,
        label: normalizeParsedLabel(parsedUrl.kind, rawLabel),
      };
    },
  },

  parseMarkdown(token: MarkdownToken, helpers: MarkdownParseHelpers): JSONContent {
    const typed = token as MarkdownToken & {
      kind?: unknown;
      targetId?: unknown;
      label?: unknown;
    };
    const kind = normalizeCollabMentionKind(typed.kind);
    const targetId = typeof typed.targetId === "string" ? typed.targetId : "";
    const label = typeof typed.label === "string" ? typed.label : "";
    return helpers.createNode("mentionChip", {
      kind,
      targetId: cleanMentionTargetId(kind, targetId),
      label: kind === "explainer" ? "" : label,
    });
  },

  renderMarkdown(node: JSONContent): string {
    const kind = normalizeCollabMentionKind(node.attrs?.["kind"]);
    const targetId = typeof node.attrs?.["targetId"] === "string" ? node.attrs["targetId"] : "";
    const label = typeof node.attrs?.["label"] === "string" ? node.attrs["label"] : "";
    const display = escapeMentionLabel(mentionDisplayText(kind, label));
    return `[${display}](${formatCollabMentionUrl(kind, cleanMentionTargetId(kind, targetId))})`;
  },

  addCommands() {
    return {
      insertMentionChip:
        (attributes) =>
        ({ commands }) =>
          commands.insertContent({
            type: this.name,
            attrs: {
              kind: normalizeCollabMentionKind(attributes.kind),
              targetId: cleanMentionTargetId(attributes.kind, attributes.targetId),
              label: attributes.kind === "explainer" ? "" : attributes.label,
            },
          }),
    };
  },
});

function collectInlineText(node: JSONContent): string {
  if (node.type === "text") {
    return node.text ?? "";
  }
  if (node.type === "hardBreak") {
    return " ";
  }
  if (node.type === "mentionChip") {
    const kind = normalizeCollabMentionKind(node.attrs?.["kind"]);
    const label = typeof node.attrs?.["label"] === "string" ? node.attrs["label"] : "";
    return mentionDisplayText(kind, label);
  }
  if (!Array.isArray(node.content)) return "";
  return node.content.map(collectInlineText).join("");
}

function truncateExcerpt(raw: string): string {
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (collapsed.length <= MAX_EXCERPT_CHARS) return collapsed;
  return `${collapsed.slice(0, MAX_EXCERPT_CHARS - 1).trimEnd()}…`;
}

function isInlineNode(node: JSONContent): boolean {
  return node.type === "text" || node.type === "mentionChip" || node.type === "hardBreak";
}

function collectMentionReferencesFromJson(
  node: JSONContent,
  seen: Set<string>,
  results: CollabMentionReference[],
): void {
  const children = node.content;
  if (!Array.isArray(children) || children.length === 0) return;

  const hasDirectInline = children.some(isInlineNode);
  if (hasDirectInline) {
    let excerpt: string | undefined;
    for (const child of children) {
      if (child.type !== "mentionChip") continue;
      const kind = normalizeCollabMentionKind(child.attrs?.["kind"]);
      const targetId =
        typeof child.attrs?.["targetId"] === "string" ? child.attrs["targetId"].trim() : "";
      if (!targetId) continue;
      const key = `${kind}:${targetId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const label = typeof child.attrs?.["label"] === "string" ? child.attrs["label"].trim() : "";
      excerpt ??= truncateExcerpt(collectInlineText(node));
      results.push({
        targetKind: kind,
        targetId,
        label: kind === "explainer" ? PRIVATE_EXPLAINER_LABEL : label,
        excerpt,
      });
    }
    return;
  }

  for (const child of children) {
    collectMentionReferencesFromJson(child, seen, results);
  }
}

/**
 * Extracts deduplicated mention chip references and one-line context excerpts from a ProseMirror
 * JSON document, a live `Y.Doc`, or GFM Markdown (ADR-0069, SIGO-799).
 */
export function extractMentionReferencesFromDoc(
  doc: JSONContent,
): readonly CollabMentionReference[] {
  const seen = new Set<string>();
  const results: CollabMentionReference[] = [];
  collectMentionReferencesFromJson(doc, seen, results);
  return results;
}

/** Extracts mention references from a live `Y.Doc`'s default body fragment. */
export function extractMentionReferencesFromYDoc(
  doc: Y.Doc,
  field: string = "default",
): readonly CollabMentionReference[] {
  const fragment = doc.getXmlFragment(field);
  if (fragment.length === 0) return [];
  const json = yXmlFragmentToProsemirrorJSON(fragment) as JSONContent;
  return extractMentionReferencesFromDoc(json);
}
