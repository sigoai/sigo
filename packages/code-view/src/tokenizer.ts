import { createHighlighterCore } from "@shikijs/core";
import type { HighlighterCore, LanguageInput, RegexEngine, ThemedToken } from "@shikijs/core/types";

import { loadShikiLanguage, resolveCodeLanguage, type SupportedCodeLanguage } from "./languages.ts";
import { splitCodeLines, type SyntaxToken, type TokenizedLine } from "./line-model.ts";
import {
  createSigoCssVariablesTheme,
  SIGO_SHIKI_THEME_NAME,
  syntaxTokenRoleFromColor,
} from "./theme.ts";

/** Injectable Shiki regex engine port (JS engine in Web Worker; native Oniguruma on Mobile). */
export type CodeHighlighterEngine = RegexEngine;

export type CodeHighlighterEngineProvider =
  | CodeHighlighterEngine
  | (() => CodeHighlighterEngine | Promise<CodeHighlighterEngine>);

export type LanguageLoader = (lang: SupportedCodeLanguage) => Promise<LanguageInput | null>;

export interface CodeHighlighterOptions {
  readonly engine?: CodeHighlighterEngineProvider | null | undefined;
  readonly loadLanguage?: LanguageLoader | undefined;
}

export type HighlightDegradeReason =
  | "no-engine"
  | "engine-error"
  | "unsupported-language"
  | "grammar-error";

export interface TokenizeResult {
  readonly lines: readonly TokenizedLine[];
  readonly language: SupportedCodeLanguage | null;
  readonly degraded: boolean;
  readonly reason?: HighlightDegradeReason | undefined;
}

export interface CodeHighlighter {
  tokenize(code: string, pathOrLang: string | null | undefined): Promise<TokenizeResult>;
  getLoadedLanguages(): readonly SupportedCodeLanguage[];
  dispose(): void;
}

const FONT_STYLE_ITALIC = 1;
const FONT_STYLE_BOLD = 2;
const FONT_STYLE_UNDERLINE = 4;
// Shiki defaults to a 500ms per-line budget, which is tight enough that cold JS-regex compilation
// for large grammars (e.g. TypeScript) on slower or emulated CPUs aborts mid-line and corrupts
// downstream token colors; 5s keeps runaway-line protection without clipping cold starts.
const TOKENIZE_TIME_LIMIT_MS = 5_000;

/** Produce synchronous plain-text tokens so clients paint frame 0 immediately without waiting on Shiki. */
export function tokenizePlainText(code: string): readonly TokenizedLine[] {
  return splitCodeLines(code).map((line): TokenizedLine => [{ text: line, role: "plain" }]);
}

function normalizeSourceForShiki(code: string): string {
  const normalized = code.replace(/\r\n/g, "\n");
  return normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
}

function toSyntaxToken(token: ThemedToken): SyntaxToken {
  const style = token.fontStyle ?? 0;
  const italic = (style & FONT_STYLE_ITALIC) !== 0;
  const bold = (style & FONT_STYLE_BOLD) !== 0;
  const underline = (style & FONT_STYLE_UNDERLINE) !== 0;
  return {
    text: token.content,
    role: syntaxTokenRoleFromColor(token.color),
    ...(italic && { italic: true }),
    ...(bold && { bold: true }),
    ...(underline && { underline: true }),
  };
}

function degradedResult(
  code: string,
  language: SupportedCodeLanguage | null,
  reason: HighlightDegradeReason,
): TokenizeResult {
  return {
    lines: tokenizePlainText(code),
    language,
    degraded: true,
    reason,
  };
}

/**
 * Create a lazy Shiki 4 core tokenizer bound to Sigo's `--syntax-*` CSS-variables theme
 * and an injected regex engine (ADR-0039). Never throws: missing or failing engines and
 * failed grammar loads always degrade cleanly to plain text.
 */
export function createCodeHighlighter(options: CodeHighlighterOptions = {}): CodeHighlighter {
  const engineProvider = options.engine ?? null;
  const loader: LanguageLoader = options.loadLanguage ?? loadShikiLanguage;

  let corePromise: Promise<HighlighterCore | null> | null = null;
  let coreInstance: HighlighterCore | null = null;
  let disposed = false;
  const loadedLanguages = new Set<SupportedCodeLanguage>();
  const inflightLanguages = new Map<SupportedCodeLanguage, Promise<boolean>>();

  async function ensureCore(): Promise<HighlighterCore | null> {
    if (disposed || !engineProvider) return null;
    if (coreInstance) return coreInstance;
    if (!corePromise) {
      corePromise = (async () => {
        try {
          const engine =
            typeof engineProvider === "function" ? await engineProvider() : engineProvider;
          const core = await createHighlighterCore({
            themes: [createSigoCssVariablesTheme()],
            langs: [],
            engine,
          });
          if (disposed) {
            core.dispose();
            return null;
          }
          coreInstance = core;
          return core;
        } catch {
          // Graceful degradation: engine creation failures fall back to plain text.
          return null;
        }
      })();
    }
    return corePromise;
  }

  async function ensureLanguage(
    core: HighlighterCore,
    lang: SupportedCodeLanguage,
  ): Promise<boolean> {
    if (loadedLanguages.has(lang)) return true;
    const existing = inflightLanguages.get(lang);
    if (existing) return existing;

    const task = (async () => {
      try {
        const grammar = await loader(lang);
        if (!grammar || disposed) return false;
        await core.loadLanguage(grammar);
        loadedLanguages.add(lang);
        return true;
      } catch {
        // Graceful degradation: grammar load errors fall back to plain text.
        return false;
      } finally {
        inflightLanguages.delete(lang);
      }
    })();

    inflightLanguages.set(lang, task);
    return task;
  }

  return {
    async tokenize(code: string, pathOrLang: string | null | undefined): Promise<TokenizeResult> {
      const language = pathOrLang ? resolveCodeLanguage(pathOrLang) : null;
      if (code.length === 0) {
        return { lines: [], language, degraded: false };
      }
      if (!language) {
        return degradedResult(code, null, "unsupported-language");
      }
      if (!engineProvider) {
        return degradedResult(code, language, "no-engine");
      }

      const core = await ensureCore();
      if (!core) {
        return degradedResult(code, language, "engine-error");
      }

      const loaded = await ensureLanguage(core, language);
      if (!loaded) {
        return degradedResult(code, language, "grammar-error");
      }

      try {
        const normalized = normalizeSourceForShiki(code);
        const rawLines = core.codeToTokensBase(normalized, {
          lang: language,
          theme: SIGO_SHIKI_THEME_NAME,
          tokenizeTimeLimit: TOKENIZE_TIME_LIMIT_MS,
        });
        const lines = rawLines.map((line): TokenizedLine => {
          if (line.length === 0) return [{ text: "", role: "plain" }];
          return line.map(toSyntaxToken);
        });
        return { lines, language, degraded: false };
      } catch {
        // Graceful degradation: runtime tokenization failures fall back to plain text.
        return degradedResult(code, language, "engine-error");
      }
    },

    getLoadedLanguages(): readonly SupportedCodeLanguage[] {
      return [...loadedLanguages];
    },

    dispose(): void {
      disposed = true;
      if (coreInstance) {
        coreInstance.dispose();
        coreInstance = null;
      }
      corePromise = null;
      loadedLanguages.clear();
      inflightLanguages.clear();
    },
  };
}
