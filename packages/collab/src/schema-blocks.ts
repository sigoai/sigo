import { Extension, type AnyExtension, type MarkdownToken } from "@tiptap/core";
import { CodeBlock } from "@tiptap/extension-code-block";

// Enhanced CodeBlock shortcut and unsupported raw HTML Markdown fallback (ADR-0069).

const FENCE_ENTER_RE = /^```([a-zA-Z0-9_+-]*)$/;

export const SigoCodeBlock: AnyExtension = CodeBlock.extend({
  addKeyboardShortcuts() {
    const parentShortcuts = this.parent?.() ?? {};
    const parentEnter = parentShortcuts["Enter"];
    return {
      ...parentShortcuts,
      Enter: (props) => {
        const { selection } = this.editor.state;
        if (selection.empty) {
          const { $from } = selection;
          if ($from.parent.type.name === "paragraph") {
            const text = $from.parent.textContent;
            const match = FENCE_ENTER_RE.exec(text);
            if (match && $from.parentOffset === text.length) {
              const language = (match[1] ?? "").trim() || null;
              return this.editor
                .chain()
                .focus()
                .deleteRange({ from: $from.start(), to: $from.end() })
                .setCodeBlock(language ? { language } : undefined)
                .run();
            }
          }
        }
        return parentEnter ? parentEnter(props) : false;
      },
    };
  },
});

const HTML_COMMENT_ONLY_RE = /^\s*(?:<!--[\s\S]*?-->\s*)+$/;
const HTML_TAG_STRIP_RE = /<[^>]+>/g;
const HTML_ATTR_TITLE_RE = /\b(?:title|aria-label)=["']([^"']+)["']/i;
const HTML_ATTR_SRC_RE = /\bsrc=["'](https?:\/\/[^"']+)["']/i;

/**
 * Preserves unsupported raw HTML blocks (such as embeds or custom widgets) as plain-text paragraphs
 * while silently skipping pure HTML comments like `<!-- block:<id> -->` (ADR-0069).
 */
export const UnsupportedHtmlMarkdownFallback: AnyExtension = Extension.create({
  name: "sigoUnsupportedHtmlFallback",
  markdownTokenName: "html",
  parseMarkdown(token: MarkdownToken) {
    const raw = (token.raw ?? "").trim();
    if (!raw || HTML_COMMENT_ONLY_RE.test(raw)) return [];
    const stripped = raw
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(HTML_TAG_STRIP_RE, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (stripped.length > 0) {
      return [{ type: "paragraph", content: [{ type: "text", text: stripped }] }];
    }
    const title = HTML_ATTR_TITLE_RE.exec(raw)?.[1]?.trim();
    const src = HTML_ATTR_SRC_RE.exec(raw)?.[1]?.trim();
    const fallback = [title, src].filter(Boolean).join(" ");
    if (fallback.length > 0) {
      return [{ type: "paragraph", content: [{ type: "text", text: fallback }] }];
    }
    return [];
  },
});
