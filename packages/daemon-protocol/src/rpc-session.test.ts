import { createMemoryCarrierPair, openLocalSession, type Session } from "@sigo/secure-channel";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DaemonRpcError } from "./errors.ts";
import { BotsService, ConnectorsService, StatusCode } from "./gen/index.ts";
import { createDaemonRpcServer, type DaemonRpcServer } from "./rpc-server.ts";
import {
  createDaemonRpcSession,
  DEFAULT_UNARY_DEADLINE_MS,
  EnvironmentRequestUnsent,
  type DaemonRpcSession,
} from "./rpc-session.ts";

class Refused extends Error {}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

async function connect(): Promise<{ raw: Session; server: DaemonRpcServer }> {
  const [left, right] = createMemoryCarrierPair();
  const [raw, peer] = await Promise.all([
    openLocalSession(left, "initiator"),
    openLocalSession(right, "responder"),
  ]);
  const server = createDaemonRpcServer(peer);
  cleanups.push(() => {
    server.dispose();
    raw.close();
    peer.close();
  });
  return { raw, server };
}

function createGate() {
  const listeners = new Set<() => void>();
  let error: Error | undefined;
  return {
    listeners,
    current: () => error,
    observe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next: Error | undefined) {
      error = next;
      for (const listener of listeners) listener();
    },
  };
}

const isGateError = (error: unknown) => error instanceof Refused;

function listConnectors(session: DaemonRpcSession, signal?: AbortSignal) {
  return session.rpc.unary(
    ConnectorsService.method.listConnectors,
    {},
    { ...(signal && { signal }) },
  );
}

describe("createDaemonRpcSession", () => {
  it("runs calls once the raw stream opens", async () => {
    const { raw, server } = await connect();
    server.handleUnary(ConnectorsService.method.listConnectors, () => ({ environmentId: "env-1" }));
    const session = createDaemonRpcSession({
      open: async (options) => {
        await Promise.resolve();
        return raw.openStream(options);
      },
      isGateError,
    });
    await expect(listConnectors(session)).resolves.toMatchObject({ environmentId: "env-1" });
  });

  it("rejects immediately with the active gate error and never opens a stream", async () => {
    const gate = createGate();
    const refused = new Refused("revoked");
    gate.set(refused);
    const open = vi.fn();
    const session = createDaemonRpcSession({ open, gate, isGateError });
    await expect(listConnectors(session)).rejects.toBe(refused);
    expect(() => session.openStream({ priority: "control" })).toThrow(refused);
    expect(open).not.toHaveBeenCalled();
  });

  it("aborts an in-flight stream with the gate error and resets the peer", async () => {
    const { raw, server } = await connect();
    let peerSignal: AbortSignal | undefined;
    server.handleServerStream(BotsService.method.streamBots, async function* (_input, context) {
      peerSignal = context.signal;
      yield {};
      await new Promise<void>((resolve) => {
        context.signal.addEventListener("abort", () => resolve(), { once: true });
      });
    });
    const gate = createGate();
    const session = createDaemonRpcSession({
      open: (options) => raw.openStream(options),
      gate,
      isGateError,
    });
    const stream = session.rpc.serverStream(BotsService.method.streamBots, {});
    const events = stream[Symbol.asyncIterator]();
    await expect(events.next()).resolves.toMatchObject({ done: false });
    const next = events.next();
    const refused = new Refused("revoked");
    gate.set(refused);
    await expect(next).rejects.toBe(refused);
    await vi.waitFor(() => expect(peerSignal?.aborted).toBe(true));
    expect(gate.listeners.size).toBe(0);
  });

  it("reports a call that fails before its first frame as unsent", async () => {
    const offline = new Error("offline");
    const session = createDaemonRpcSession({ open: () => Promise.reject(offline), isGateError });
    const error = await listConnectors(session).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(EnvironmentRequestUnsent);
    expect(error).toMatchObject({ cause: offline });
  });

  it("keeps a gate error raised while opening", async () => {
    const refused = new Refused("not in account");
    const session = createDaemonRpcSession({ open: () => Promise.reject(refused), isGateError });
    await expect(listConnectors(session)).rejects.toBe(refused);
  });

  it("reports a caller abort as unsent only until the request frame is sent", async () => {
    const { raw, server } = await connect();
    const started = Promise.withResolvers<void>();
    server.handleUnary(ConnectorsService.method.listConnectors, () => {
      started.resolve();
      return new Promise(() => {});
    });
    const reason = new Error("timed out");

    const waiting = new AbortController();
    const never = createDaemonRpcSession({ open: () => new Promise(() => {}), isGateError });
    const unsent = listConnectors(never, waiting.signal);
    waiting.abort(reason);
    await expect(unsent).rejects.toMatchObject({ name: "EnvironmentRequestUnsent", cause: reason });

    const running = new AbortController();
    const live = createDaemonRpcSession({
      open: (options) => raw.openStream(options),
      isGateError,
    });
    const sent = listConnectors(live, running.signal);
    await started.promise;
    running.abort(reason);
    await expect(sent).rejects.toBe(reason);
  });

  it("does not report a dispatched write as unsent when its acknowledgment is delayed", async () => {
    const { raw, server } = await connect();
    const received = Promise.withResolvers<void>();
    const ack = Promise.withResolvers<void>();
    server.handleUnary(ConnectorsService.method.disconnectConnector, () => {
      received.resolve();
      return {};
    });
    const session = createDaemonRpcSession({
      open: (options) => {
        const stream = raw.openStream(options);
        const send = stream.send.bind(stream);
        stream.send = async (bytes) => {
          await send(bytes);
          // The transport can finish its write before reporting the acknowledgment to its caller.
          stream.close();
          await ack.promise;
        };
        return stream;
      },
      isGateError,
    });
    const controller = new AbortController();
    const write = session.rpc.unary(
      ConnectorsService.method.disconnectConnector,
      { connectionId: "conn-1" },
      { signal: controller.signal },
    );
    try {
      await received.promise;
      const reason = new Error("Lost the acknowledgment");
      controller.abort(reason);
      await expect(write).rejects.toBe(reason);
    } finally {
      ack.resolve();
    }
  });

  it("checks a guarded write once its stream is open and cancels it as unsent", async () => {
    const { raw, server } = await connect();
    const removed = vi.fn(() => ({}));
    server.handleUnary(ConnectorsService.method.disconnectConnector, removed);
    let current = true;
    const opened: ReturnType<Session["openStream"]>[] = [];
    const session = createDaemonRpcSession({
      open: async (options) => {
        const stream = raw.openStream(options);
        opened.push(stream);
        await Promise.resolve();
        current = false;
        return stream;
      },
      isGateError,
    });
    class Moved extends EnvironmentRequestUnsent {}
    const guarded = session.guardedRpc(() => {
      if (!current) throw new Moved();
    });
    const input = { connectionId: "conn-1" };
    await expect(
      guarded.unary(ConnectorsService.method.disconnectConnector, input),
    ).rejects.toBeInstanceOf(Moved);
    expect(opened[0]?.signal.aborted).toBe(true);
    await session.rpc.unary(ConnectorsService.method.disconnectConnector, input);
    expect(removed).toHaveBeenCalledTimes(1);
  });

  it("resets a raw stream that opens after its call was aborted", async () => {
    const { raw } = await connect();
    const opening = Promise.withResolvers<ReturnType<Session["openStream"]>>();
    const controller = new AbortController();
    const session = createDaemonRpcSession({ open: () => opening.promise, isGateError });
    const call = listConnectors(session, controller.signal);
    controller.abort(new Error("left"));
    await expect(call).rejects.toBeInstanceOf(EnvironmentRequestUnsent);
    const late = raw.openStream({ priority: "control" });
    opening.resolve(late);
    await vi.waitFor(() => expect(late.signal.aborted).toBe(true));
  });

  it("passes RPC errors and lost channels after send through unchanged", async () => {
    const { raw, server } = await connect();
    const started = Promise.withResolvers<void>();
    server.handleUnary(ConnectorsService.method.listConnectors, () => {
      throw new DaemonRpcError(StatusCode.UNAVAILABLE, "runtime_unavailable", "down");
    });
    server.handleUnary(ConnectorsService.method.disconnectConnector, () => {
      started.resolve();
      return new Promise(() => {});
    });
    const session = createDaemonRpcSession({
      open: (options) => raw.openStream(options),
      isGateError,
    });
    await expect(listConnectors(session)).rejects.toMatchObject({
      name: "DaemonRpcError",
      domainCode: "runtime_unavailable",
    });
    const write = session.rpc
      .unary(ConnectorsService.method.disconnectConnector, { connectionId: "conn-1" })
      .catch((caught: unknown) => caught);
    await started.promise;
    raw.close(new Error("channel lost"));
    const error = await write;
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(EnvironmentRequestUnsent);
  });

  it("bounds unary calls unless the caller chooses a deadline", async () => {
    const { raw, server } = await connect();
    const started = Promise.withResolvers<void>();
    server.handleUnary(ConnectorsService.method.listConnectors, () => {
      started.resolve();
      return new Promise(() => {});
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    cleanups.push(() => vi.useRealTimers());
    const session = createDaemonRpcSession({
      open: (options) => raw.openStream(options),
      isGateError,
    });
    const bounded = listConnectors(session).catch((caught: unknown) => caught);
    let settled = false;
    const unbounded = session.rpc
      .unary(ConnectorsService.method.listConnectors, {}, { deadlineMs: 0 })
      .catch(() => {})
      .finally(() => (settled = true));
    await started.promise;
    await vi.advanceTimersByTimeAsync(DEFAULT_UNARY_DEADLINE_MS);
    await expect(bounded).resolves.toMatchObject({ status: StatusCode.DEADLINE_EXCEEDED });
    expect(settled).toBe(false);
    session.close();
    await unbounded;
  });

  it("closes open streams and refuses new calls after close", async () => {
    const { raw } = await connect();
    const session = createDaemonRpcSession({
      open: (options) => raw.openStream(options),
      isGateError,
    });
    const stream = session.openStream({ priority: "control" });
    const reason = new Error("signed out");
    session.close(reason);
    await expect(session.closed).resolves.toBe(reason);
    expect(stream.signal.reason).toBe(reason);
    expect(() => session.openStream({ priority: "control" })).toThrow(reason);
  });
});
