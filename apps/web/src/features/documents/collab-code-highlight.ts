import { resolveCodeLanguage, type SupportedCodeLanguage } from "@sigo/code-view";
import { createCodeViewJsEngine } from "@sigo/code-view/js-engine";
import type { SyntaxTokenRole } from "@sigo/code-view/theme";
import { createCodeHighlighter, type CodeHighlighter } from "@sigo/code-view/tokenizer";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";

// ProseMirror decoration plugin that applies lazy Shiki syntax highlighting using Sigo's
// `--syntax-*` CSS variables via `@sigo/code-view` (ADR-0039, ADR-0069).

interface CachedTokenSpan {
  readonly fromOffset: number;
  readonly toOffset: number;
  readonly role: SyntaxTokenRole;
  readonly italic: boolean;
  readonly bold: boolean;
}

const MAX_CACHE_ENTRIES = 256;
const tokenCache = new Map<string, readonly CachedTokenSpan[]>();
const inflightKeys = new Set<string>();
let sharedHighlighter: CodeHighlighter | null = null;

function getSharedCodeHighlighter(): CodeHighlighter {
  if (!sharedHighlighter) {
    sharedHighlighter = createCodeHighlighter({ engine: createCodeViewJsEngine });
  }
  return sharedHighlighter;
}

function cacheKey(language: SupportedCodeLanguage, code: string): string {
  return `${language}\0${code}`;
}

function storeCachedSpans(key: string, spans: readonly CachedTokenSpan[]): void {
  if (tokenCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = tokenCache.keys().next().value;
    if (oldest !== undefined) tokenCache.delete(oldest);
  }
  tokenCache.set(key, spans);
}

export const CODE_BLOCK_LANGUAGE_OPTIONS: readonly {
  readonly value: string;
  readonly label: string;
}[] = [
  { value: "", label: "Plain text" },
  { value: "bash", label: "Bash" },
  { value: "typescript", label: "TypeScript" },
  { value: "tsx", label: "TSX" },
  { value: "javascript", label: "JavaScript" },
  { value: "json", label: "JSON" },
  { value: "python", label: "Python" },
  { value: "rust", label: "Rust" },
  { value: "go", label: "Go" },
  { value: "sql", label: "SQL" },
  { value: "html", label: "HTML" },
  { value: "css", label: "CSS" },
  { value: "yaml", label: "YAML" },
  { value: "toml", label: "TOML" },
  { value: "markdown", label: "Markdown" },
  { value: "diff", label: "Diff" },
];

export const collabCodeHighlightPluginKey: PluginKey<DecorationSet> = new PluginKey<DecorationSet>(
  "sigoCollabCodeHighlight",
);

interface PendingHighlightRequest {
  readonly key: string;
  readonly language: SupportedCodeLanguage;
  readonly code: string;
}

function buildCodeDecorations(doc: ProseMirrorNode): {
  readonly decorations: DecorationSet;
  readonly missing: readonly PendingHighlightRequest[];
} {
  const decorations: Decoration[] = [];
  const missing: PendingHighlightRequest[] = [];

  doc.descendants((node, pos) => {
    if (node.type.name !== "codeBlock") return;
    const rawLang = node.attrs["language"];
    if (typeof rawLang !== "string" || rawLang.trim().length === 0) return;
    const language = resolveCodeLanguage(rawLang);
    if (!language) return;
    const code = node.textContent;
    if (code.length === 0) return;

    const key = cacheKey(language, code);
    const cached = tokenCache.get(key);
    if (!cached) {
      missing.push({ key, language, code });
      return;
    }

    const contentStart = pos + 1;
    for (const span of cached) {
      if (span.role === "plain" && !span.italic && !span.bold) continue;
      const from = contentStart + span.fromOffset;
      const to = contentStart + span.toOffset;
      if (to <= from || to > contentStart + node.content.size) continue;
      const classes = [`sigo-syntax-${span.role}`];
      if (span.italic) classes.push("sigo-syntax-italic");
      if (span.bold) classes.push("sigo-syntax-bold");
      decorations.push(
        Decoration.inline(from, to, {
          class: classes.join(" "),
          "data-syntax-role": span.role,
        }),
      );
    }
  });

  return {
    decorations: DecorationSet.create(doc, decorations),
    missing,
  };
}

function scheduleHighlightRequests(
  requests: readonly PendingHighlightRequest[],
  getView: () => EditorView | null,
): void {
  if (requests.length === 0) return;
  const highlighter = getSharedCodeHighlighter();

  for (const request of requests) {
    if (tokenCache.has(request.key) || inflightKeys.has(request.key)) continue;
    inflightKeys.add(request.key);

    void highlighter
      .tokenize(request.code, request.language)
      .then((result) => {
        const spans: CachedTokenSpan[] = [];
        let offset = 0;
        for (let lineIdx = 0; lineIdx < result.lines.length; lineIdx += 1) {
          if (lineIdx > 0) offset += 1; // '\n' separator
          const line = result.lines[lineIdx];
          if (!line) continue;
          for (const token of line) {
            const len = token.text.length;
            if (len > 0) {
              spans.push({
                fromOffset: offset,
                toOffset: offset + len,
                role: token.role,
                italic: token.italic === true,
                bold: token.bold === true,
              });
              offset += len;
            }
          }
        }
        storeCachedSpans(request.key, spans);
        const view = getView();
        if (view && !view.isDestroyed) {
          view.dispatch(view.state.tr.setMeta(collabCodeHighlightPluginKey, { refresh: true }));
        }
      })
      .finally(() => {
        inflightKeys.delete(request.key);
      });
  }
}

/** Creates the ProseMirror plugin that paints `--syntax-*` inline decorations inside code blocks. */
export function createCollabCodeHighlightPlugin(): Plugin<DecorationSet> {
  let activeView: EditorView | null = null;
  let pendingInitial: readonly PendingHighlightRequest[] = [];

  return new Plugin<DecorationSet>({
    key: collabCodeHighlightPluginKey,

    state: {
      init(_config, state) {
        const built = buildCodeDecorations(state.doc);
        pendingInitial = built.missing;
        return built.decorations;
      },
      apply(tr, oldSet, _oldState, newState) {
        const refresh = Boolean(tr.getMeta(collabCodeHighlightPluginKey));
        if (!tr.docChanged && !refresh) return oldSet;
        const built = buildCodeDecorations(newState.doc);
        scheduleHighlightRequests(built.missing, () => activeView);
        return built.decorations;
      },
    },

    view(editorView) {
      activeView = editorView;
      if (pendingInitial.length > 0) {
        const initial = pendingInitial;
        pendingInitial = [];
        scheduleHighlightRequests(initial, () => activeView);
      }
      return {
        update(view) {
          activeView = view;
        },
        destroy() {
          activeView = null;
        },
      };
    },

    props: {
      decorations(state) {
        return collabCodeHighlightPluginKey.getState(state) ?? DecorationSet.empty;
      },
    },
  });
}
