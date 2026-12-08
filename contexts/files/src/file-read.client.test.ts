import { afterEach, describe, expect, test, vi } from "vitest";

import {
  createFilesChannelClient,
  createFilesPrefetchController,
  filesReadAllKey,
  filesReadFilePrefixKey,
  filesReadQueryKey,
  filesReadRootPrefixKey,
  type FilesClientTransportEvents,
} from "./client.ts";
import {
  decodeFilesFrame,
  encodeFilesFrame,
  FILES_CHANNEL_VERSION,
  FILES_PREFETCH_DELAY_MS,
  FILES_PREFETCH_WINDOW_BYTES,
  MAX_FILES_FRAME_BYTES,
  type FilesFileReadMeta,
  type FilesRequestHeader,
} from "./contract.ts";

function createFakeTransport(maxConcurrentOps = 8) {
  const sent: FilesRequestHeader[] = [];
  let events: FilesClientTransportEvents | undefined;
  let closed = false;

  return {
    sent,
    factory(nextEvents: FilesClientTransportEvents) {
      closed = false;
      events = nextEvents;
      queueMicrotask(() => {
        if (!closed) {
          nextEvents.open();
          nextEvents.message(
            encodeFilesFrame({
              id: 0,
              op: "hello",
              version: FILES_CHANNEL_VERSION,
              maxFrameBytes: MAX_FILES_FRAME_BYTES,
              maxConcurrentOps,
            }),
          );
        }
      });
      return {
        send(bytes: Uint8Array<ArrayBuffer>) {
          sent.push(decodeFilesFrame(bytes, "up").header);
        },
        close() {
          if (closed) return;
          closed = true;
          events?.close();
        },
      };
    },
    push(header: Parameters<typeof encodeFilesFrame>[0], payload?: Uint8Array) {
      events?.message(encodeFilesFrame(header, payload));
    },
  };
}

const SAMPLE_META: FilesFileReadMeta = {
  root: "r1",
  path: "src/app.ts",
  size: 11,
  kind: "text",
  mime: "text/plain",
  lineCount: 1,
  totalLineCount: 1,
  truncated: false,
  gitState: null,
  revision: 1,
  mtimeMs: 1_700_000_000_000,
  sensitive: false,
};

afterEach(() => {
  vi.useRealTimers();
});

describe("FilesChannelClient.readFile streaming", () => {
  test("delivers onMeta on first frame and reassembles multi-chunk binary payloads", async () => {
    const fake = createFakeTransport();
    const client = createFilesChannelClient({ connect: fake.factory });

    const seenMetas: FilesFileReadMeta[] = [];
    const readPromise = client.readFile("r1", "src/app.ts", {
      priority: "peek",
      purpose: "open",
      onMeta: (meta) => seenMetas.push(meta),
    });

    await expect.poll(() => fake.sent.length).toBe(1);
    const req = fake.sent[0];
    if (!req) throw new Error("Expected file.read request");
    expect(req).toEqual({
      id: req.id,
      op: "file.read",
      root: "r1",
      path: "src/app.ts",
      purpose: "open",
    });

    fake.push({ id: req.id, op: "file.read.meta", meta: SAMPLE_META, done: false, partial: false });
    expect(seenMetas).toEqual([SAMPLE_META]);

    fake.push(
      { id: req.id, op: "file.read.chunk", seq: 0, done: false },
      new TextEncoder().encode("hello "),
    );
    fake.push(
      { id: req.id, op: "file.read.chunk", seq: 1, done: true },
      new TextEncoder().encode("world"),
    );

    const reply = await readPromise;
    expect(reply.meta).toEqual(SAMPLE_META);
    expect(reply.partial).toBe(false);
    expect(new TextDecoder().decode(reply.bytes)).toBe("hello world");
    client.dispose();
  });

  test("resolves immediately on done=true meta frame for binary files", async () => {
    const fake = createFakeTransport();
    const client = createFilesChannelClient({ connect: fake.factory });

    const binaryMeta: FilesFileReadMeta = {
      ...SAMPLE_META,
      path: "data.sqlite",
      kind: "binary",
      mime: "application/x-sqlite3",
      size: 2_400_000,
      lineCount: null,
      totalLineCount: null,
    };

    const readPromise = client.readFile("r1", "data.sqlite", { priority: "peek" });
    await expect.poll(() => fake.sent.length).toBe(1);
    const req = fake.sent[0];
    if (!req) throw new Error("Expected file.read request");

    fake.push({ id: req.id, op: "file.read.meta", meta: binaryMeta, done: true, partial: false });
    const reply = await readPromise;
    expect(reply.meta).toEqual(binaryMeta);
    expect(reply.bytes.byteLength).toBe(0);
    client.dispose();
  });

  test("supports mid-stream cancellation and frees concurrency slot", async () => {
    const fake = createFakeTransport(1);
    const client = createFilesChannelClient({ connect: fake.factory, maxConcurrentOps: 1 });

    const ac = new AbortController();
    const p1 = client.readFile("r1", "big.txt", { priority: "prefetch", signal: ac.signal });

    await expect.poll(() => fake.sent.length).toBe(1);
    const req1 = fake.sent[0];
    if (!req1) throw new Error("Expected first request");
    expect(req1).toMatchObject({ op: "file.read", path: "big.txt" });

    // Queue a peek request while prefetch holds the single slot.
    const p2 = client.readFile("r1", "next.txt", { priority: "peek" });

    // Receive metadata + first chunk, then cancel mid-stream.
    fake.push({
      id: req1.id,
      op: "file.read.meta",
      meta: SAMPLE_META,
      done: false,
      partial: false,
    });
    fake.push(
      { id: req1.id, op: "file.read.chunk", seq: 0, done: false },
      new Uint8Array([1, 2, 3]),
    );
    ac.abort();

    await expect(p1).rejects.toMatchObject({ code: "cancelled" });
    expect(fake.sent).toContainEqual({ id: 0, op: "cancel", targetId: req1.id });

    // Slot freed -> queued peek request dispatches immediately.
    await expect
      .poll(() => fake.sent.some((m) => m.op === "file.read" && m.path === "next.txt"))
      .toBe(true);
    const req2 = fake.sent.find((m) => m.op === "file.read" && m.path === "next.txt");
    if (!req2) throw new Error("Expected second request");
    fake.push({ id: req2.id, op: "file.read.meta", meta: SAMPLE_META, done: true, partial: false });
    await expect(p2).resolves.toMatchObject({ meta: SAMPLE_META });
    client.dispose();
  });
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
