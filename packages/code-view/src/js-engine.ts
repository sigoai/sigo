import { createJavaScriptRegexEngine } from "@shikijs/engine-javascript";

import type { CodeHighlighterEngine } from "./tokenizer.ts";

/**
 * Create the Shiki JavaScript regex engine for Web and Desktop Workers (ADR-0039).
 * Isolated in `@sigo/code-view/js-engine` so Mobile never bundles it and can inject
 * `react-native-shiki-engine` through the same `CodeHighlighterEngine` port.
 */
export function createCodeViewJsEngine(): CodeHighlighterEngine {
  return createJavaScriptRegexEngine();
}
