import { describe, expect, test } from "vitest";

import {
  createFilesChannelClient,
  FilesClientError,
  filesDiffAllKey,
  filesDiffFilePrefixKey,
  filesDiffQueryKey,
  filesDiffRootPrefixKey,
  type FilesClientTransportEvents,
} from "./client.ts";
import {
  decodeFilesFrame,
  encodeFilesFrame,
  FILES_CHANNEL_VERSION,
  MAX_FILES_FRAME_BYTES,
  type FilesDiffHunk,
  type FilesFileDiffMeta,
  type FilesRequestHeader,
} from "./contract.ts";

function createFakeTransport() {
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
              maxConcurrentOps: 8,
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

const SAMPLE_META: FilesFileDiffMeta = {
  root: "r1",
  path: "src/app.ts",
  status: "modified",
  added: 1,
  removed: 1,
  binary: false,
  oversized: false,
  untracked: false,
  sensitive: false,
  revision: 2,
};

const SAMPLE_HUNKS: readonly FilesDiffHunk[] = [
  {
    header: "@@ -1,1 +1,1 @@",
    oldStart: 1,
    oldLines: 1,
    newStart: 1,
    newLines: 1,
    lines: [
      { kind: "remove", oldLine: 1, newLine: null, text: "const x = 1;" },
      { kind: "add", oldLine: null, newLine: 1, text: "const x = 2;" },
    ],
  },
];

describe("FilesChannelClient.readDiff", () => {
  test("reassembles multi-chunk structured hunks and validates via Zod", async () => {
    const fake = createFakeTransport();
    const client = createFilesChannelClient({ connect: fake.factory });

    const seenMetas: FilesFileDiffMeta[] = [];
    const promise = client.readDiff("r1", "src/app.ts", {
      priority: "peek",
      onMeta: (meta) => seenMetas.push(meta),
    });

    await expect.poll(() => fake.sent.length).toBe(1);
    const req = fake.sent[0];
    if (!req) throw new Error("Expected file.diff request");
    expect(req).toEqual({ id: req.id, op: "file.diff", root: "r1", path: "src/app.ts" });

    fake.push({ id: req.id, op: "file.diff.meta", meta: SAMPLE_META, done: false });
    expect(seenMetas).toEqual([SAMPLE_META]);

    const encoded = new TextEncoder().encode(JSON.stringify(SAMPLE_HUNKS));
    const mid = Math.floor(encoded.byteLength / 2);
    fake.push({ id: req.id, op: "file.diff.chunk", seq: 0, done: false }, encoded.subarray(0, mid));
    fake.push({ id: req.id, op: "file.diff.chunk", seq: 1, done: true }, encoded.subarray(mid));

    const reply = await promise;
    expect(reply).toEqual({ meta: SAMPLE_META, hunks: SAMPLE_HUNKS });
    client.dispose();
  });

  test("resolves immediately with empty hunks when file.diff.meta reports done=true (binary/oversized)", async () => {
    const fake = createFakeTransport();
    const client = createFilesChannelClient({ connect: fake.factory });

    const promise = client.readDiff("r1", "data/large.txt");
    await expect.poll(() => fake.sent.length).toBe(1);
    const req = fake.sent[0];
    if (!req) throw new Error("Expected request");

    const oversizedMeta: FilesFileDiffMeta = {
      ...SAMPLE_META,
      path: "data/large.txt",
      oversized: true,
      added: 0,
      removed: 0,
    };
    fake.push({ id: req.id, op: "file.diff.meta", meta: oversizedMeta, done: true });

    await expect(promise).resolves.toEqual({ meta: oversizedMeta, hunks: [] });
    client.dispose();
  });

  test("fails closed with protocol_error on malformed hunk JSON and sends cancel on abort", async () => {
    const fake = createFakeTransport();
    const client = createFilesChannelClient({ connect: fake.factory });

    const badPromise = client.readDiff("r1", "src/app.ts");
    await expect.poll(() => fake.sent.length).toBe(1);
    const req1 = fake.sent[0];
    if (!req1) throw new Error("Expected request");

    fake.push({ id: req1.id, op: "file.diff.meta", meta: SAMPLE_META, done: false });
    fake.push(
      { id: req1.id, op: "file.diff.chunk", seq: 0, done: true },
      new TextEncoder().encode('[{"bad":true}]'),
    );
    await expect(badPromise).rejects.toThrow(FilesClientError);
    await expect(badPromise).rejects.toMatchObject({ code: "protocol_error" });

    // Cancellation emits `cancel` frame.
    const ac = new AbortController();
    const cancelPromise = client.readDiff("r1", "src/app.ts", { signal: ac.signal });
    await expect.poll(() => fake.sent.length).toBe(2);
    const req2 = fake.sent[1];
    if (!req2) throw new Error("Expected second request");
    ac.abort();
    await expect(cancelPromise).rejects.toMatchObject({ code: "cancelled" });
    expect(fake.sent.some((f) => f.op === "cancel" && f.targetId === req2.id)).toBe(true);
    client.dispose();
  });

  test("exports hierarchical diff query keys matching read keys", () => {
    expect(filesDiffAllKey("env-1")).toEqual(["environment", "env-1", "files", "diff"]);
    expect(filesDiffRootPrefixKey("env-1", "root-1")).toEqual([
      "environment",
      "env-1",
      "files",
      "diff",
      "root-1",
    ]);
    expect(filesDiffFilePrefixKey("env-1", "root-1", "src/a.ts")).toEqual([
      "environment",
      "env-1",
      "files",
      "diff",
      "root-1",
      "src/a.ts",
    ]);
    expect(filesDiffQueryKey("env-1", "root-1", "src/a.ts", 3)).toEqual([
      "environment",
      "env-1",
      "files",
      "diff",
      "root-1",
      "src/a.ts",
      3,
    ]);
  });
});
