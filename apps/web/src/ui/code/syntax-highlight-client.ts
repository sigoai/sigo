import { resolveCodeLanguage, type TokenizedLine } from "@sigo/code-view";
import { useEffect, useState } from "react";

import {
  syntaxHighlightResponseSchema,
  type SyntaxHighlightRequest,
} from "./syntax-highlight-protocol.ts";

export type SyntaxHighlightState = "plain" | "ready" | "degraded";

export interface SyntaxHighlightOutcome {
  readonly tokens: readonly TokenizedLine[] | null;
  readonly state: SyntaxHighlightState;
  readonly language: string | null;
}

export interface SyntaxWorkerLike {
  postMessage(data: unknown): void;
  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
  terminate(): void;
}

export interface SyntaxHighlightRequestOptions {
  readonly signal?: AbortSignal | undefined;
  readonly sensitive?: boolean | undefined;
}

export interface SyntaxHighlightClient {
  highlight(
    code: string,
    pathOrLang: string,
    options?: SyntaxHighlightRequestOptions,
  ): Promise<SyntaxHighlightOutcome>;
  dispose(): void;
}

export interface CreateSyntaxHighlightClientOptions {
  readonly createWorker?: (() => SyntaxWorkerLike) | undefined;
  readonly maxCacheEntries?: number | undefined;
}

const DEFAULT_MAX_CACHE_ENTRIES = 40;
const MAX_CACHEABLE_CHARS = 600_000;

function defaultCreateWorker(): SyntaxWorkerLike {
  if (typeof Worker === "undefined") {
    throw new Error("Web Worker is unavailable in this environment.");
  }
  return new Worker(new URL("./syntax-highlight.worker.ts", import.meta.url), {
    type: "module",
  });
}

function makeCacheKey(language: string, code: string): string {
  return `${language}\0${code.length}\0${code}`;
}

/**
 * Create a Web Worker syntax-highlighting client with memory-only LRU caching
 * (never caches sensitive files, never writes to disk) and silent plain-text degradation
 * whenever the worker or regex engine is unavailable or fails (ADR-0039).
 */
export function createSyntaxHighlightClient(
  options: CreateSyntaxHighlightClientOptions = {},
): SyntaxHighlightClient {
  const createWorker = options.createWorker ?? defaultCreateWorker;
  const maxCacheEntries = options.maxCacheEntries ?? DEFAULT_MAX_CACHE_ENTRIES;

  let worker: SyntaxWorkerLike | null = null;
  let workerUnavailable = false;
  let disposed = false;
  let nextId = 1;

  const pending = new Map<
    number,
    {
      readonly language: string;
      readonly cacheKey: string | null;
      readonly resolve: (outcome: SyntaxHighlightOutcome) => void;
    }
  >();

  // Memory-only LRU token cache (never persisted to disk).
  const cache = new Map<string, readonly TokenizedLine[]>();

  function cacheGet(key: string): readonly TokenizedLine[] | undefined {
    const hit = cache.get(key);
    if (!hit) return undefined;
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }

  function cacheSet(key: string, lines: readonly TokenizedLine[]): void {
    cache.delete(key);
    cache.set(key, lines);
    if (cache.size > maxCacheEntries) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
  }

  function failAllPending(): void {
    for (const entry of pending.values()) {
      entry.resolve({ tokens: null, state: "degraded", language: entry.language });
    }
    pending.clear();
  }

  function onWorkerMessage(event: Event): void {
    const data = "data" in event ? (event as MessageEvent<unknown>).data : undefined;
    const parsed = syntaxHighlightResponseSchema.safeParse(data);
    if (!parsed.success) return;

    const reply = parsed.data;
    const entry = pending.get(reply.id);
    if (!entry) return;
    pending.delete(reply.id);

    if (!reply.ok || reply.degraded) {
      entry.resolve({ tokens: null, state: "degraded", language: entry.language });
      return;
    }

    if (entry.cacheKey) {
      cacheSet(entry.cacheKey, reply.lines);
    }
    entry.resolve({
      tokens: reply.lines,
      state: "ready",
      language: reply.language ?? entry.language,
    });
  }

  function onWorkerError(): void {
    workerUnavailable = true;
    if (worker) {
      worker.removeEventListener("message", onWorkerMessage);
      worker.removeEventListener("error", onWorkerError);
      worker.terminate();
      worker = null;
    }
    failAllPending();
  }

  function ensureWorker(): SyntaxWorkerLike | null {
    if (disposed || workerUnavailable) return null;
    if (worker) return worker;
    try {
      const created = createWorker();
      created.addEventListener("message", onWorkerMessage);
      created.addEventListener("error", onWorkerError);
      worker = created;
      return created;
    } catch {
      // Graceful degradation: environments without Worker support stay in plain text.
      workerUnavailable = true;
      return null;
    }
  }

  return {
    async highlight(
      code: string,
      pathOrLang: string,
      requestOptions: SyntaxHighlightRequestOptions = {},
    ): Promise<SyntaxHighlightOutcome> {
      const language = resolveCodeLanguage(pathOrLang);
      if (!language || code.length === 0) {
        return { tokens: null, state: "degraded", language };
      }
      if (requestOptions.signal?.aborted) {
        return { tokens: null, state: "plain", language };
      }

      const cacheable = !requestOptions.sensitive && code.length <= MAX_CACHEABLE_CHARS;
      const cacheKey = cacheable ? makeCacheKey(language, code) : null;
      if (cacheKey) {
        const hit = cacheGet(cacheKey);
        if (hit) {
          return { tokens: hit, state: "ready", language };
        }
      }

      const activeWorker = ensureWorker();
      if (!activeWorker) {
        return { tokens: null, state: "degraded", language };
      }

      return new Promise<SyntaxHighlightOutcome>((resolve) => {
        const id = nextId++;
        const onAbort = (): void => {
          if (pending.delete(id)) {
            resolve({ tokens: null, state: "plain", language });
          }
        };

        if (requestOptions.signal) {
          requestOptions.signal.addEventListener("abort", onAbort, { once: true });
        }

        pending.set(id, {
          language,
          cacheKey,
          resolve(outcome) {
            if (requestOptions.signal) {
              requestOptions.signal.removeEventListener("abort", onAbort);
            }
            resolve(outcome);
          },
        });

        const payload: SyntaxHighlightRequest = { id, code, pathOrLang: language };
        try {
          // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Dedicated Web Worker postMessage takes no targetOrigin argument
          activeWorker.postMessage(payload);
        } catch {
          pending.delete(id);
          if (requestOptions.signal) {
            requestOptions.signal.removeEventListener("abort", onAbort);
          }
          onWorkerError();
          resolve({ tokens: null, state: "degraded", language });
        }
      });
    },

    dispose(): void {
      disposed = true;
      if (worker) {
        worker.removeEventListener("message", onWorkerMessage);
        worker.removeEventListener("error", onWorkerError);
        worker.terminate();
        worker = null;
      }
      failAllPending();
      cache.clear();
    },
  };
}

let sharedClient: SyntaxHighlightClient | null = null;

/** Browser-session singleton syntax-highlighting Web Worker client. */
export function getSharedSyntaxHighlightClient(): SyntaxHighlightClient {
  if (!sharedClient) {
    sharedClient = createSyntaxHighlightClient();
  }
  return sharedClient;
}

export interface UseSyntaxHighlightOptions {
  readonly code: string;
  readonly pathOrLang: string;
  readonly enabled?: boolean | undefined;
  readonly sensitive?: boolean | undefined;
  readonly client?: SyntaxHighlightClient | undefined;
}

interface HighlightStateEntry extends SyntaxHighlightOutcome {
  readonly key: string;
}

/**
 * React hook for progressive syntax highlighting:
 * paints plain text synchronously on frame 0 (`state: "plain"`, `tokens: null`)
 * and swaps in Worker-produced `--syntax-*` tokens asynchronously without blocking layout.
 */
export function useSyntaxHighlight(options: UseSyntaxHighlightOptions): SyntaxHighlightOutcome {
  const { code, pathOrLang, enabled = true, sensitive = false, client } = options;
  const language = resolveCodeLanguage(pathOrLang);
  const requestKey = `${language ?? ""}\0${sensitive ? "1" : "0"}\0${code.length}\0${code}`;

  const [entry, setEntry] = useState<HighlightStateEntry | null>(null);

  useEffect(() => {
    if (!enabled || !language || code.length === 0) return;

    const controller = new AbortController();
    const activeClient = client ?? getSharedSyntaxHighlightClient();

    void activeClient
      .highlight(code, language, { signal: controller.signal, sensitive })
      .then((outcome) => {
        if (controller.signal.aborted) return;
        setEntry({ key: requestKey, ...outcome });
      });

    return () => {
      controller.abort();
    };
  }, [enabled, language, code, sensitive, client, requestKey]);

  if (!enabled || !language || code.length === 0) {
    return { tokens: null, state: "degraded", language };
  }

  if (entry && entry.key === requestKey) {
    return { tokens: entry.tokens, state: entry.state, language: entry.language };
  }

  return { tokens: null, state: "plain", language };
}
