import { createCodeViewJsEngine } from "@sigo/code-view/js-engine";
import { createCodeHighlighter } from "@sigo/code-view/tokenizer";

import {
  syntaxHighlightRequestSchema,
  type SyntaxHighlightResponse,
} from "./syntax-highlight-protocol.ts";

// Dedicated Web Worker running Shiki 4 core with the JavaScript regex engine and lazy per-language grammars (ADR-0039).
// Runs entirely off the main thread so frame-0 plain-text painting is never blocked.

const highlighter = createCodeHighlighter({
  engine: createCodeViewJsEngine,
});

function postResponse(response: SyntaxHighlightResponse): void {
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Dedicated Web Worker global postMessage takes no targetOrigin argument
  globalThis.postMessage(response);
}

globalThis.addEventListener("message", (event: MessageEvent<unknown>) => {
  const parsed = syntaxHighlightRequestSchema.safeParse(event.data);
  if (!parsed.success) return;

  const { id, code, pathOrLang } = parsed.data;
  void highlighter
    .tokenize(code, pathOrLang)
    .then((result) => {
      postResponse({
        id,
        ok: true,
        lines: result.lines.map((line) => [...line]),
        language: result.language,
        degraded: result.degraded,
        ...(result.reason && { reason: result.reason }),
      });
    })
    .catch((error: unknown) => {
      postResponse({
        id,
        ok: false,
        error: error instanceof Error ? error.message : "Syntax worker error",
      });
    });
});
