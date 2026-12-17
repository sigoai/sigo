import { afterEach, describe, expect, test, vi } from "vitest";

import {
  createFilesPrefetchController,
  filesReadAllKey,
  filesReadFilePrefixKey,
  filesReadQueryKey,
  filesReadRootPrefixKey,
} from "./client.ts";
import { FILES_PREFETCH_DELAY_MS, FILES_PREFETCH_WINDOW_BYTES } from "./contract.ts";

afterEach(() => {
  vi.useRealTimers();
});

describe("Files query key helpers", () => {
  test("builds hierarchical memory-only TanStack Query keys for watch invalidation", () => {
    expect(filesReadAllKey("env-1")).toEqual(["environment", "env-1", "files", "read"]);
    expect(filesReadRootPrefixKey("env-1", "root-a")).toEqual([
      "environment",
      "env-1",
      "files",
      "read",
      "root-a",
    ]);
    expect(filesReadFilePrefixKey("env-1", "root-a", "src/a.ts")).toEqual([
      "environment",
      "env-1",
      "files",
      "read",
      "root-a",
      "src/a.ts",
    ]);
    expect(filesReadQueryKey("env-1", "root-a", "src/a.ts", 4)).toEqual([
      "environment",
      "env-1",
      "files",
      "read",
      "root-a",
      "src/a.ts",
      4,
    ]);
  });
});

describe("createFilesPrefetchController", () => {
  test("prefetches after 120ms hover, cancels on leave, and never prefetches sensitive files", () => {
    vi.useFakeTimers();
    const calls: Array<{ path: string; windowBytes: number; signal: AbortSignal }> = [];
    const controller = createFilesPrefetchController({
      onPrefetch(target, windowBytes, signal) {
        calls.push({ path: target.path, windowBytes, signal });
      },
    });

    // Leave before 120ms -> never prefetches.
    controller.hoverStart({
      environmentKey: "e1",
      rootHandle: "r1",
      path: "README.md",
      revision: 1,
    });
    vi.advanceTimersByTime(FILES_PREFETCH_DELAY_MS - 10);
    controller.hoverEnd("README.md");
    vi.advanceTimersByTime(200);
    expect(calls).toHaveLength(0);

    // Stay >= 120ms -> prefetches with 64 KiB window; leaving afterwards aborts signal.
    controller.hoverStart({
      environmentKey: "e1",
      rootHandle: "r1",
      path: "src/index.ts",
      revision: 2,
    });
    vi.advanceTimersByTime(FILES_PREFETCH_DELAY_MS);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.path).toBe("src/index.ts");
    expect(calls[0]?.windowBytes).toBe(FILES_PREFETCH_WINDOW_BYTES);
    expect(calls[0]?.signal.aborted).toBe(false);

    controller.hoverEnd("src/index.ts");
    expect(calls[0]?.signal.aborted).toBe(true);

    // Sensitive files are NEVER prefetched even after hovering for 1 second.
    for (const sensitivePath of [
      ".env",
      "apps/.env.local",
      "cert.pem",
      "tls.key",
      "id_ed25519",
      "a.p12",
      ".npmrc",
      ".netrc",
    ]) {
      controller.hoverStart({
        environmentKey: "e1",
        rootHandle: "r1",
        path: sensitivePath,
        revision: 1,
      });
      vi.advanceTimersByTime(1_000);
    }
    expect(calls).toHaveLength(1);
    controller.dispose();
  });
});
