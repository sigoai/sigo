import { describe, expect, test, vi } from "vitest";

import {
  createFilesChannelClient,
  createFilesTreeModel,
  type FilesClientTransportEvents,
} from "./client.ts";
import {
  decodeFilesFrame,
  encodeFilesFrame,
  FILES_CHANNEL_VERSION,
  FILES_RESUME_VERSION,
  FILES_TOPIC_VERSION,
  MAX_FILES_FRAME_BYTES,
  type FilesRequestHeader,
  type FilesRootInfo,
  type FilesWatchEvent,
} from "./contract.ts";

function createFakeTransport(version = FILES_CHANNEL_VERSION) {
  const sent: FilesRequestHeader[] = [];
  let events: FilesClientTransportEvents | undefined;
  let closed = false;
  let connections = 0;

  return {
    sent,
    get connections() {
      return connections;
    },
    factory(nextEvents: FilesClientTransportEvents) {
      connections += 1;
      closed = false;
      events = nextEvents;
      queueMicrotask(() => {
        if (!closed) {
          nextEvents.open();
          nextEvents.message(
            encodeFilesFrame({
              id: 0,
              op: "hello",
              version,
              maxFrameBytes: MAX_FILES_FRAME_BYTES,
              maxConcurrentOps: 2,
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
    push(header: Parameters<typeof encodeFilesFrame>[0]) {
      events?.message(encodeFilesFrame(header));
    },
    drop() {
      if (closed) return;
      closed = true;
      events?.close();
    },
  };
}

const ROOT_A: FilesRootInfo = {
  handle: "root-a",
  name: "repo-a",
  kind: "git",
  branch: "main",
  isRemoteMachine: false,
  revision: 1,
};

describe("FilesChannelClient.watchRoot", () => {
  test("subscribes, delivers ordered watch events, sends cancel on unsubscribe, and re-subscribes on reconnect", async () => {
    const fake = createFakeTransport();
    const client = createFilesChannelClient({
      connect: fake.factory,
      reconnectBaseDelayMs: 10,
      reconnectMaxDelayMs: 20,
    });

    const received: FilesWatchEvent[] = [];
    const watchPromise = client.watchRoot("root-a", (event) => received.push(event));

    await expect.poll(() => fake.sent.some((m) => m.op === "watch")).toBe(true);
    const firstWatch = fake.sent.find((m) => m.op === "watch");
    if (!firstWatch || firstWatch.op !== "watch") throw new Error("Expected watch request.");

    expect(client.isWatchingRoot?.("root-a")).toBe(false);
    fake.push({ id: firstWatch.id, op: "watch.ok", root: "root-a" });
    expect(client.isWatchingRoot?.("root-a")).toBe(true);
    const unsubscribe = await watchPromise;

    fake.push({
      id: firstWatch.id,
      op: "watch.event",
      root: "root-a",
      seq: 1,
      dirs: ["", "src"],
      files: [{ path: "src/live.ts", kind: "create" }],
      gitMetaChanged: false,
      changesChanged: true,
    });
    expect(received).toHaveLength(1);
    expect(received[0]?.dirs).toEqual(["", "src"]);
    expect(received[0]?.files).toEqual([{ path: "src/live.ts", kind: "create" }]);

    // Drop transport -> client reconnects and automatically re-issues watch.
    fake.drop();
    expect(client.isWatchingRoot?.("root-a")).toBe(false);
    await expect
      .poll(() => fake.sent.filter((m) => m.op === "watch").length, { timeout: 2_000 })
      .toBe(2);
    const secondWatch = fake.sent.filter((m) => m.op === "watch")[1];
    if (!secondWatch || secondWatch.op !== "watch") throw new Error("Expected resubscribed watch.");
    expect(client.isWatchingRoot?.("root-a")).toBe(false);
    fake.push({ id: secondWatch.id, op: "watch.ok", root: "root-a" });
    expect(client.isWatchingRoot?.("root-a")).toBe(true);

    fake.push({
      id: secondWatch.id,
      op: "watch.event",
      root: "root-a",
      seq: 2,
      dirs: [""],
      files: [{ path: "README.md", kind: "update" }],
      gitMetaChanged: true,
      changesChanged: true,
      branch: "feat/reconnected",
    });
    expect(received).toHaveLength(2);
    expect(received[1]?.branch).toBe("feat/reconnected");

    // Unsubscribe sends cancel for the active watch id.
    unsubscribe();
    expect(client.isWatchingRoot?.("root-a")).toBe(false);
    expect(fake.sent.at(-1)).toEqual({ id: 0, op: "cancel", targetId: secondWatch.id });

    client.dispose();
  });
});

test.each([FILES_RESUME_VERSION, FILES_TOPIC_VERSION])(
  "a Files v%s client resumes its applied sequence and refreshes only after a snapshot fallback",
  async (version) => {
    const fake = createFakeTransport(version);
    const topic = version === FILES_TOPIC_VERSION;
    const request = (generation: string, seq: number) =>
      topic ? { topic: true, cursor: { generation, seq } } : { cursor: { id: generation, seq } };
    const ack = (generation: string, resumed: boolean, through = 0) =>
      topic ? { generation, resumed, through } : { id: generation, resumed };
    const client = createFilesChannelClient({
      connect: fake.factory,
      reconnectBaseDelayMs: 10,
      reconnectMaxDelayMs: 20,
    });
    const received: number[] = [];
    const onReconnect = vi.fn();
    const watching = client.watchRoot("root-a", (event) => received.push(event.seq), {
      onReconnect,
    });
    const mounts = () => fake.sent.flatMap((header) => (header.op === "watch" ? [header] : []));
    const event = (id: number, seq: number) =>
      ({
        id,
        op: "watch.event",
        root: "root-a",
        seq,
        dirs: [""],
        files: [],
        gitMetaChanged: false,
        changesChanged: true,
      }) as const;
    try {
      await expect.poll(mounts).toHaveLength(1);
      const initial = mounts().at(-1);
      if (!initial) throw new Error("Missing initial watch");
      expect(initial.resume).toEqual(topic ? { topic: true } : {});
      fake.push({
        id: initial.id,
        op: "watch.ok",
        root: "root-a",
        resume: ack("stream", false),
      });
      await watching;
      fake.push(event(initial.id, 1));

      fake.drop();
      await expect.poll(mounts).toHaveLength(2);
      const resumed = mounts().at(-1);
      if (!resumed) throw new Error("Missing resumed watch");
      expect(resumed.resume).toEqual(request("stream", 1));
      fake.push({
        id: resumed.id,
        op: "watch.ok",
        root: "root-a",
        resume: ack("stream", true, 2),
      });
      expect(client.isWatchingRoot?.("root-a")).toBe(!topic);
      fake.push(event(resumed.id, 1));
      fake.push(event(resumed.id, 2));
      expect(client.isWatchingRoot?.("root-a")).toBe(true);
      expect(received).toEqual([1, 2]);
      expect(onReconnect).not.toHaveBeenCalled();

      fake.drop();
      await expect.poll(mounts).toHaveLength(3);
      const unchanged = mounts().at(-1);
      if (!unchanged) throw new Error("Missing unchanged watch");
      expect(unchanged.resume).toEqual(request("stream", 2));
      fake.push({
        id: unchanged.id,
        op: "watch.ok",
        root: "root-a",
        resume: ack("stream", true, 2),
      });
      expect(client.isWatchingRoot?.("root-a")).toBe(true);
      expect(received).toEqual([1, 2]);
      expect(onReconnect).not.toHaveBeenCalled();

      fake.drop();
      await expect.poll(mounts).toHaveLength(4);
      const fallback = mounts().at(-1);
      if (!fallback) throw new Error("Missing fallback watch");
      fake.push({
        id: fallback.id,
        op: "watch.ok",
        root: "root-a",
        resume: ack("new", false),
      });
      fake.push(event(fallback.id, 1));
      expect(received).toEqual([1, 2, 1]);
      expect(onReconnect).toHaveBeenCalledOnce();
    } finally {
      client.dispose();
    }
  },
);

describe("FilesTreeModel watch helpers", () => {
  test("getAffectedLoadedDirs selects only loaded directories and resolves compacted single-child chains", () => {
    const model = createFilesTreeModel();
    model.setFocusedRoot("env:root-a", ROOT_A);
    model.setDirLoaded(
      "env:root-a",
      "",
      [
        { name: "apps/web/src", path: "apps/web/src", kind: "dir", chain: ["apps", "web", "src"] },
        { name: "docs", path: "docs", kind: "dir" },
        { name: "README.md", path: "README.md", kind: "file" },
      ],
      false,
    );
    model.setDirLoaded(
      "env:root-a",
      "apps/web/src",
      [{ name: "index.ts", path: "apps/web/src/index.ts", kind: "file" }],
      false,
    );
    // Note: "docs" is NOT loaded!

    // Unloaded directory "docs" must NOT be returned.
    expect(model.getAffectedLoadedDirs("env:root-a", ["docs", "docs/nested"])).toEqual([]);

    // Direct match on loaded "apps/web/src".
    expect(model.getAffectedLoadedDirs("env:root-a", ["apps/web/src"])).toEqual(["apps/web/src"]);

    // Intermediate segment "apps/web" of compacted chain "apps/web/src" invalidates its parent "".
    expect(model.getAffectedLoadedDirs("env:root-a", ["apps/web"])).toEqual([""]);

    // Overflow refreshes all loaded dirs only (not unloaded "docs").
    expect(model.getAffectedLoadedDirs("env:root-a", [], true)).toEqual(["", "apps/web/src"]);

    // updateRootBranch updates activeRoot.branch cleanly.
    model.updateRootBranch("env:root-a", "feat/live");
    expect(model.getSnapshot().activeRoot?.branch).toBe("feat/live");

    // evictDir removes stale directory state.
    model.evictDir("env:root-a", "apps/web/src");
    expect(model.getDirState("env:root-a", "apps/web/src")).toBeUndefined();
  });
});
