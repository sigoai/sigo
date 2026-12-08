import { describe, expect, test } from "vitest";

import {
  createFilesChannelClient,
  type FilesClientTransport,
  type FilesClientTransportEvents,
} from "./client.ts";
import {
  decodeFilesFrame,
  encodeFilesFrame,
  FILES_CHANNEL_VERSION,
  FILES_MAX_OPEN_WATCHED_FILES,
  FILES_REMOTE_POLL_INTERVAL_MS,
  FilesFrameError,
  MAX_FILES_FRAME_BYTES,
  type FilesRequestHeader,
  type FilesResponseHeader,
} from "./contract.ts";

function createFakeTransport() {
  const sent: FilesRequestHeader[] = [];
  let currentEvents: FilesClientTransportEvents | undefined;
  let openCount = 0;

  const factory = (events: FilesClientTransportEvents): FilesClientTransport => {
    openCount += 1;
    currentEvents = events;
    queueMicrotask(() => {
      events.open();
      events.message(
        encodeFilesFrame({
          id: 0,
          op: "hello",
          version: FILES_CHANNEL_VERSION,
          maxFrameBytes: MAX_FILES_FRAME_BYTES,
          maxConcurrentOps: 8,
        }),
      );
    });
    return {
      send(bytes) {
        sent.push(decodeFilesFrame(bytes, "up").header);
      },
      close() {
        // Closed by client.
      },
    };
  };

  return {
    factory,
    sent,
    get openCount() {
      return openCount;
    },
    pushServer(header: FilesResponseHeader) {
      currentEvents?.message(encodeFilesFrame(header));
    },
    dropConnection() {
      currentEvents?.close();
    },
  };
}

describe("remote Files channel contract", () => {
  test("exports 2s remote poll interval and round-trips visibility and open_files frames", () => {
    expect(FILES_REMOTE_POLL_INTERVAL_MS).toBe(2_000);
    expect(FILES_MAX_OPEN_WATCHED_FILES).toBe(32);

    const visFrame = encodeFilesFrame({ id: 0, op: "visibility", visible: false });
    expect(decodeFilesFrame(visFrame, "up").header).toEqual({
      id: 0,
      op: "visibility",
      visible: false,
    });

    const openFrame = encodeFilesFrame({
      id: 0,
      op: "open_files",
      root: "root-remote-1",
      paths: ["README.md", "src/index.ts"],
    });
    expect(decodeFilesFrame(openFrame, "up").header).toEqual({
      id: 0,
      op: "open_files",
      root: "root-remote-1",
      paths: ["README.md", "src/index.ts"],
    });
  });

  test("rejects unsafe relative paths or excessive path counts in open_files frames", () => {
    const badPathBytes = encodeRawHeader({
      id: 0,
      op: "open_files",
      root: "r1",
      paths: ["../etc/passwd"],
    });
    expect(() => decodeFilesFrame(badPathBytes, "up")).toThrow(FilesFrameError);

    const tooManyBytes = encodeRawHeader({
      id: 0,
      op: "open_files",
      root: "r1",
      paths: Array.from({ length: FILES_MAX_OPEN_WATCHED_FILES + 1 }, (_, i) => `f${i}.txt`),
    });
    expect(() => decodeFilesFrame(tooManyBytes, "up")).toThrow(FilesFrameError);
  });
});

function encodeRawHeader(header: object): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(header));
  const out = new Uint8Array(4 + json.byteLength);
  new DataView(out.buffer).setUint32(0, json.byteLength, false);
  out.set(json, 4);
  return out;
}

describe("FilesChannelClient visibility and open-file tracking", () => {
  test("sends visibility and open_files frames and replays them on reconnect", async () => {
    const fake = createFakeTransport();
    const client = createFilesChannelClient({
      connect: fake.factory,
      reconnectBaseDelayMs: 10,
      reconnectMaxDelayMs: 20,
    });

    try {
      client.setVisible?.(false);
      const untrack = client.trackOpenFile?.("root-1", "src/app.ts");
      expect(untrack).toBeTypeOf("function");

      const watchPromise = client.watchRoot("root-1", () => {});
      await new Promise((resolve) => setTimeout(resolve, 20));

      const watchReq = fake.sent.find((frame) => frame.op === "watch");
      expect(watchReq).toBeDefined();
      fake.pushServer({ id: watchReq!.id, op: "watch.ok", root: "root-1" });
      const unwatch = await watchPromise;

      expect(fake.sent).toContainEqual({ id: 0, op: "visibility", visible: false });
      expect(fake.sent).toContainEqual({
        id: 0,
        op: "open_files",
        root: "root-1",
        paths: ["src/app.ts"],
      });

      client.setVisible?.(true);
      expect(fake.sent).toContainEqual({ id: 0, op: "visibility", visible: true });

      // Drop connection and verify reconnect replays open_files state.
      fake.sent.length = 0;
      fake.dropConnection();
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(fake.openCount).toBeGreaterThanOrEqual(2);
      expect(fake.sent).toContainEqual({
        id: 0,
        op: "open_files",
        root: "root-1",
        paths: ["src/app.ts"],
      });

      // Untracking sends empty paths list.
      fake.sent.length = 0;
      untrack?.();
      expect(fake.sent).toContainEqual({
        id: 0,
        op: "open_files",
        root: "root-1",
        paths: [],
      });
      unwatch();
    } finally {
      client.dispose();
    }
  });
});
