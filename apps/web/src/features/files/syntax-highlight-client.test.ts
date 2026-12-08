import { createCodeHighlighter, type CodeHighlighter } from "@sigo/code-view";
import { createCodeViewJsEngine } from "@sigo/code-view/js-engine";
import { describe, expect, test, vi } from "vitest";

import { createSyntaxHighlightClient, type SyntaxWorkerLike } from "./syntax-highlight-client.ts";
import { syntaxHighlightRequestSchema } from "./syntax-highlight-protocol.ts";

/** In-process test double simulating a real Web Worker executing @sigo/code-view asynchronously. */
function createFakeCodeWorker(highlighter: CodeHighlighter): SyntaxWorkerLike {
  const messageListeners = new Set<(event: MessageEvent<unknown>) => void>();
  const errorListeners = new Set<(event: Event) => void>();
  let terminated = false;

  return {
    postMessage(data: unknown) {
      if (terminated) return;
      const parsed = syntaxHighlightRequestSchema.safeParse(data);
      if (!parsed.success) return;
      const req = parsed.data;
      void highlighter.tokenize(req.code, req.pathOrLang).then((result) => {
        if (terminated) return;
        const payload = {
          id: req.id,
          ok: true as const,
          lines: result.lines,
          language: result.language,
          degraded: result.degraded,
          ...(result.reason && { reason: result.reason }),
        };
        const event = { data: payload } as MessageEvent<unknown>;
        for (const listener of messageListeners) listener(event);
      });
    },
    addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      const fn =
        typeof listener === "function" ? listener : (ev: Event) => listener.handleEvent(ev);
      if (type === "message") {
        messageListeners.add(fn);
      } else if (type === "error") {
        errorListeners.add(fn);
      }
    },
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      if (type === "message") {
        messageListeners.delete(listener as (event: MessageEvent<unknown>) => void);
      } else if (type === "error") {
        errorListeners.delete(listener as (event: Event) => void);
      }
    },
    terminate() {
      terminated = true;
      messageListeners.clear();
      errorListeners.clear();
    },
  };
}

describe("syntax-highlight-client", () => {
  test("highlights code asynchronously through the worker and caches non-sensitive files in memory", async () => {
    const highlighter = createCodeHighlighter({ engine: createCodeViewJsEngine });
    const postSpy = vi.fn();
    const client = createSyntaxHighlightClient({
      createWorker: () => {
        const fake = createFakeCodeWorker(highlighter);
        return {
          ...fake,
          postMessage(data: unknown) {
            postSpy(data);
            // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Dedicated Web Worker test double postMessage takes no targetOrigin argument
            fake.postMessage(data);
          },
        };
      },
    });

    try {
      const first = await client.highlight("export const x = 42;\n", "index.ts");
      expect(first.state).toBe("ready");
      expect(first.language).toBe("typescript");
      expect(first.tokens).toBeTruthy();
      expect(first.tokens?.[0]?.some((t) => t.role === "keyword")).toBe(true);
      expect(postSpy).toHaveBeenCalledTimes(1);

      // Second call for identical non-sensitive content hits memory cache (no extra worker roundtrip).
      const second = await client.highlight("export const x = 42;\n", "index.ts");
      expect(second.state).toBe("ready");
      expect(postSpy).toHaveBeenCalledTimes(1);

      // Sensitive files are NEVER cached in memory.
      await client.highlight("SECRET=1\n", ".env", { sensitive: true });
      await client.highlight("SECRET=1\n", ".env", { sensitive: true });
      expect(postSpy).toHaveBeenCalledTimes(3);
    } finally {
      client.dispose();
      highlighter.dispose();
    }
  });

  test("degrades gracefully to plain text when Worker creation fails or is unavailable", async () => {
    const client = createSyntaxHighlightClient({
      createWorker: () => {
        throw new Error("Worker blocked by environment");
      },
    });

    try {
      const outcome = await client.highlight("const ok = true;\n", "app.ts");
      expect(outcome.state).toBe("degraded");
      expect(outcome.tokens).toBeNull();
      expect(outcome.language).toBe("typescript");
    } finally {
      client.dispose();
    }
  });

  test("degrades gracefully when worker emits an error event during an in-flight request", async () => {
    const errorListeners = new Set<(event: Event) => void>();
    const brokenWorker: SyntaxWorkerLike = {
      postMessage() {
        queueMicrotask(() => {
          for (const listener of errorListeners) listener(new Event("error"));
        });
      },
      addEventListener(type, listener) {
        if (type === "error" && typeof listener === "function") {
          errorListeners.add(listener);
        }
      },
      removeEventListener(type, listener) {
        if (type === "error" && typeof listener === "function") {
          errorListeners.delete(listener);
        }
      },
      terminate() {
        errorListeners.clear();
      },
    };

    const client = createSyntaxHighlightClient({ createWorker: () => brokenWorker });
    try {
      const outcome = await client.highlight("const a = 1;", "a.ts");
      expect(outcome.state).toBe("degraded");
      expect(outcome.tokens).toBeNull();
    } finally {
      client.dispose();
    }
  });

  test("returns degraded immediately without creating a worker for unsupported languages", async () => {
    const createWorker = vi.fn(() => {
      throw new Error("should not be called");
    });
    const client = createSyntaxHighlightClient({ createWorker });
    try {
      const outcome = await client.highlight("plain text\n", "README.unknown");
      expect(createWorker).not.toHaveBeenCalled();
      expect(outcome.state).toBe("degraded");
      expect(outcome.language).toBeNull();
      expect(outcome.tokens).toBeNull();
    } finally {
      client.dispose();
    }
  });
});
