import { join } from "node:path";

import { describe, expect, test, vi } from "vitest";

import type { EnvironmentStreamEvent } from "../contract.ts";
import { CoreSessions } from "./core-sessions.ts";
import { root, startFakeProjectionCore } from "./environment-projection-test-harness.ts";
import type { EnvironmentTerminalDelta } from "./environment-projection.ts";

describe("EnvironmentProjection 共享实时投影与寻址", () => {
  test("normalizes shownTitle, drops 10 Hz spinner rotations, throttles real title bursts at 0ms leading + 200ms trailing, and passes lifecycle events at 0ms", async () => {
    const flushIo = async () => {
      for (let i = 0; i < 6; i += 1) {
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    };

    const socketPath = join(root, "proj-title-throttle.sock");
    const core = await startFakeProjectionCore(socketPath);
    core.setSnapshotTerminals([
      { address: "t1", name: null, title: "✳ Implement feature", state: "live" },
    ]);
    core.setListTerminals([
      { address: "t1", name: null, title: "✳ Implement feature", state: "live" },
    ]);

    const sessions = new CoreSessions([socketPath], {
      persistent: true,
      environmentId: "env-proj-title",
      environmentName: () => "Mac",
    });
    const projection = sessions.projection!;
    const streamEvents: EnvironmentStreamEvent[] = [];
    const deltas: EnvironmentTerminalDelta[] = [];
    projection.subscribeStream((event) => streamEvents.push(event));
    projection.subscribeDeltas((delta) => deltas.push(delta));

    try {
      const initial = await projection.ensureReady();
      expect(initial.directory.cores[0]?.terminals[0]?.title).toBe("Implement feature");
      await expect.poll(() => core.stats().listCalls).toBeGreaterThanOrEqual(1);
      await flushIo();

      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      streamEvents.length = 0;
      deltas.length = 0;

      // 1. 10 Hz spinner-only rotations that normalize to the same title produce 0 downstream pushes.
      const spinnerFrames = [
        "⠋ Implement feature",
        "⠙ Implement feature",
        "⠹ Implement feature",
        "⠸ Implement feature",
        "✳ Implement feature",
        "✶ Implement feature",
        "✻ Implement feature",
        "✽ Implement feature",
        "Implement feature ⠋",
        "✳ Implement feature ◓",
      ];
      for (const frame of spinnerFrames) {
        core.pushEvent("title", "t1", { title: frame });
      }
      await flushIo();
      await vi.advanceTimersByTimeAsync(500);
      expect(streamEvents).toEqual([]);
      expect(deltas).toEqual([]);

      // 2. First real normalized title change emits at 0 ms (Leading edge).
      core.pushEvent("title", "t1", { title: "✳ Step 1" });
      await flushIo();
      expect(streamEvents).toHaveLength(1);
      expect(streamEvents[0]).toMatchObject({
        kind: "delta",
        upserts: [{ address: "t1", title: "Step 1" }],
      });
      expect(deltas).toHaveLength(1);
      expect(deltas[0]).toMatchObject({
        origin: "event",
        changedAddress: "t1",
        eventType: "title",
      });
      expect(deltas[0]?.terminals.get("t1")?.title).toBe("Step 1");

      streamEvents.length = 0;
      deltas.length = 0;

      // 3. Rapid real title changes inside the 200 ms window buffer until the trailing edge,
      // while status, foreground, and created events pass through at 0 ms immediately.
      core.pushEvent("title", "t1", { title: "⠋ Step 2" });
      core.pushEvent("title", "t1", { title: "⠙ Step 3" });
      core.pushEvent("title", "t1", { title: "Step 4 ⠹" });
      await flushIo();
      await vi.advanceTimersByTimeAsync(199);
      expect(streamEvents).toEqual([]);
      expect(deltas).toEqual([]);

      core.pushEvent("status", "t1", { status: { app: "claude" } });
      core.pushEvent("foreground", "t1", { cwd: "/workspace/step4", argv: ["claude"] });
      core.pushEvent("created", "t4", {
        address: "t4",
        name: "worker",
        title: "✳ Spawned task ⠋",
        state: "live",
      });
      await flushIo();

      expect(deltas.map((d) => d.eventType)).toEqual(["status", "foreground", "created"]);
      expect(
        streamEvents.some(
          (e) =>
            e.kind === "delta" &&
            e.upserts?.some((u) => u.address === "t4" && u.title === "Spawned task"),
        ),
      ).toBe(true);
      expect(
        streamEvents.some(
          (e) =>
            e.kind === "delta" &&
            e.upserts?.some((u) => u.address === "t1" && u.cwd === "/workspace/step4"),
        ),
      ).toBe(true);

      streamEvents.length = 0;
      deltas.length = 0;

      // Advance the final 1 ms to hit 200 ms: trailing edge emits coalesced "Step 4" once.
      await vi.advanceTimersByTimeAsync(1);
      expect(streamEvents).toHaveLength(1);
      expect(streamEvents[0]).toMatchObject({
        kind: "delta",
        upserts: [{ address: "t1", title: "Step 4", cwd: "/workspace/step4" }],
      });
      expect(deltas).toHaveLength(1);
      expect(deltas[0]?.eventType).toBe("title");
      expect(deltas[0]?.terminals.get("t1")?.title).toBe("Step 4");

      streamEvents.length = 0;
      deltas.length = 0;

      // 4. While in the post-trailing cooldown window, another title change + immediate `finished`
      // delivers `finished` at 0 ms and cancels the pending title timer so no late event fires.
      core.pushEvent("title", "t1", { title: "✳ Final step" });
      core.pushEvent("finished", "t1", { exit_code: 0, finished_ms: 12_345 });
      await flushIo();

      expect(deltas.map((d) => d.eventType)).toEqual(["finished"]);
      expect(streamEvents).toHaveLength(1);
      expect(streamEvents[0]).toMatchObject({
        kind: "delta",
        upserts: [{ address: "t1", state: "finished", title: "Final step", exitCode: 0 }],
      });

      streamEvents.length = 0;
      deltas.length = 0;
      await vi.advanceTimersByTimeAsync(500);
      expect(streamEvents).toEqual([]);
      expect(deltas).toEqual([]);

      sessions.close();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      sessions.close();
    }
  });

  test("derives readonly scratch metadata from sigo.scratch without exposing raw labels and emits upsert deltas when scratch label changes", async () => {
    const socketPath = join(root, "core-scratch-labels.sock");
    const core = await startFakeProjectionCore(socketPath);
    const sessions = new CoreSessions([socketPath], {
      persistent: true,
      environmentId: "env-scratch-labels",
      environmentName: () => "Mac",
    });
    const projection = sessions.projection!;
    const streamEvents: EnvironmentStreamEvent[] = [];
    const stopStream = projection.subscribeStream((event) => streamEvents.push(event));

    try {
      await projection.ensureReady();
      streamEvents.length = 0;

      // 1. Created terminal with sigo.scratch derives `scratch: { root }` and strips raw `labels`.
      core.pushEvent("created", "t9", {
        address: "t9",
        name: null,
        title: "zsh",
        state: "live",
        labels: { "sigo.scratch": "/repo/main", "other.internal": "do-not-leak" },
      });

      await vi.waitFor(() => {
        expect(
          streamEvents.some(
            (e) => e.kind === "delta" && e.upserts?.some((u) => u.address === "t9"),
          ),
        ).toBe(true);
      });

      const createdUpsert = streamEvents
        .flatMap((e) => (e.kind === "delta" ? (e.upserts ?? []) : []))
        .find((u) => u.address === "t9");
      expect(createdUpsert).toMatchObject({
        address: "t9",
        scratch: { root: "/repo/main" },
      });
      expect("labels" in (createdUpsert ?? {})).toBe(false);

      streamEvents.length = 0;

      // 2. Unrelated label changes do not emit stream upserts.
      core.pushEvent("labels", "t9", {
        labels: { "sigo.scratch": "/repo/main", "herdr.seen": "2" },
      });
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(streamEvents).toEqual([]);

      // 3. Clearing sigo.scratch emits a terminal upsert delta removing `scratch`.
      core.pushEvent("labels", "t9", {
        labels: { "herdr.seen": "2" },
      });
      await vi.waitFor(() => {
        expect(
          streamEvents.some(
            (e) => e.kind === "delta" && e.upserts?.some((u) => u.address === "t9"),
          ),
        ).toBe(true);
      });

      const clearedUpsert = streamEvents
        .flatMap((e) => (e.kind === "delta" ? (e.upserts ?? []) : []))
        .find((u) => u.address === "t9");
      expect(clearedUpsert).toBeDefined();
      expect(clearedUpsert?.scratch).toBeUndefined();
      expect("labels" in (clearedUpsert ?? {})).toBe(false);

      // Snapshot also reflects the cleared scratch metadata.
      const snapshotTerminal = projection
        .getSnapshot()
        ?.directory.cores[0]?.terminals.find((t) => t.address === "t9");
      expect(snapshotTerminal).toBeDefined();
      expect(snapshotTerminal?.scratch).toBeUndefined();

      stopStream();
    } finally {
      sessions.close();
    }
  });

  test("derives scratch foregroundBusy for child shells and shell scripts (PID and argv fallback) and emits foreground deltas", async () => {
    const socketPath = join(root, "core-scratch-fg.sock");
    const core = await startFakeProjectionCore(socketPath);
    const sessions = new CoreSessions([socketPath], {
      persistent: true,
      environmentId: "env-scratch-fg",
      environmentName: () => "Mac",
      projection: {
        resolveProgram: (_app, argv) => {
          const bin = argv[0]?.split("/").at(-1) ?? "";
          if (bin === "zsh" || bin === "sh" || bin === "bash") {
            return { key: "shell", name: bin, agent: false };
          }
          return { key: "program", name: bin || "cmd", agent: false };
        },
      },
    });
    const projection = sessions.projection!;
    const streamEvents: EnvironmentStreamEvent[] = [];
    const stopStream = projection.subscribeStream((event) => streamEvents.push(event));

    try {
      await projection.ensureReady();
      streamEvents.length = 0;

      // 1. Scratch terminal starts with root shell pid=100; idle foreground has same pid=100.
      core.pushEvent("created", "s1", {
        address: "s1",
        name: null,
        title: "zsh",
        state: "live",
        pid: 100,
        argv: ["/bin/zsh", "-l"],
        foreground: { pid: 100, argv: ["/bin/zsh", "-l"], cwd: "/repo/main" },
        labels: { "sigo.scratch": "/repo/main" },
      });

      await vi.waitFor(() => {
        expect(
          streamEvents.some(
            (e) => e.kind === "delta" && e.upserts?.some((u) => u.address === "s1"),
          ),
        ).toBe(true);
      });
      const initialUpsert = streamEvents
        .flatMap((e) => (e.kind === "delta" ? (e.upserts ?? []) : []))
        .find((u) => u.address === "s1");
      expect(initialUpsert?.program).toEqual({ key: "shell", name: "zsh", agent: false });
      expect(initialUpsert?.scratch).toEqual({ root: "/repo/main", foregroundBusy: false });

      streamEvents.length = 0;

      // 2. Child shell script (`sh -c "sleep 100"`) resolves to program.key="shell" but distinct pid=205 -> foregroundBusy: true.
      core.pushEvent("foreground", "s1", {
        pid: 205,
        argv: ["sh", "-c", "sleep 100"],
        cwd: "/repo/main",
      });
      await vi.waitFor(() => {
        expect(
          streamEvents.some(
            (e) =>
              e.kind === "delta" &&
              e.upserts?.some((u) => u.address === "s1" && u.scratch?.foregroundBusy === true),
          ),
        ).toBe(true);
      });
      const childShellUpsert = streamEvents
        .flatMap((e) => (e.kind === "delta" ? (e.upserts ?? []) : []))
        .find((u) => u.address === "s1");
      expect(childShellUpsert?.program).toEqual({ key: "shell", name: "sh", agent: false });
      expect(childShellUpsert?.scratch).toEqual({ root: "/repo/main", foregroundBusy: true });

      streamEvents.length = 0;

      // 3. Returning to root shell pid=100 clears foregroundBusy back to false.
      core.pushEvent("foreground", "s1", {
        pid: 100,
        argv: ["/bin/zsh", "-l"],
        cwd: "/repo/main",
      });
      await vi.waitFor(() => {
        expect(
          streamEvents.some(
            (e) =>
              e.kind === "delta" &&
              e.upserts?.some((u) => u.address === "s1" && u.scratch?.foregroundBusy === false),
          ),
        ).toBe(true);
      });

      streamEvents.length = 0;

      // 4. Synthetic terminal without PIDs compares foreground argv vs root argv (`bash ./dev.sh` -> busy, root argv -> idle).
      core.pushEvent("created", "s2", {
        address: "s2",
        name: null,
        title: "zsh",
        state: "live",
        argv: ["/bin/zsh", "-l"],
        foreground: { argv: ["bash", "./dev.sh"], cwd: "/repo/main" },
        labels: { "sigo.scratch": "/repo/main" },
      });
      await vi.waitFor(() => {
        expect(
          streamEvents.some(
            (e) =>
              e.kind === "delta" &&
              e.upserts?.some((u) => u.address === "s2" && u.scratch?.foregroundBusy === true),
          ),
        ).toBe(true);
      });

      core.pushEvent("foreground", "s2", {
        argv: ["/bin/zsh", "-l"],
        cwd: "/repo/main",
      });
      await vi.waitFor(() => {
        expect(
          streamEvents.some(
            (e) =>
              e.kind === "delta" &&
              e.upserts?.some((u) => u.address === "s2" && u.scratch?.foregroundBusy === false),
          ),
        ).toBe(true);
      });

      stopStream();
    } finally {
      sessions.close();
    }
  });
});
