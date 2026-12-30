import {
  isRelayId,
  MAX_RELAY_CHANNELS,
  RELAY_DATA_RECEIPT,
  RELAY_DATA_RECEIVED,
  RELAY_DIAL,
  RELAY_PAIRED,
  RELAY_POOL,
  RELAY_PROTOCOL_V2,
  RELAY_V2_CLOSE,
  RELAY_V2_DIAL_LIMIT,
  RELAY_V2_DIAL_TIMEOUT_MS,
  RELAY_V2_MAX_FRAME,
  RELAY_V2_POOL_SIZE,
  RELAY_V2_WINDOW_BYTES,
  RELAY_V2_WINDOW_FRAMES,
} from "@sigo/relay/contract";
import { z } from "zod";

const DATA_TAG = "relay-v2";
const POOL_OFFER_TIMEOUT_MS = 10_000;
const protocolBinding = z.object({
  generation: z.string(),
  linkGeneration: z.string(),
});

export const relayV2HostState = {
  version: z.literal(2).optional(),
  poolOffers: z.array(z.object({ ticket: z.string(), expiresAt: z.number() })).optional(),
};

export const idleHostSocket = protocolBinding.extend({ role: z.literal("v2-pool") });
export const pairedSocket = protocolBinding.extend({
  role: z.literal("v2-paired"),
  side: z.enum(["client", "host"]),
  pairId: z.string(),
  pending: z.array(z.object({ receipt: z.string(), bytes: z.number() })),
});
export const closedV2Socket = z.object({ role: z.literal("v2-closed") });

const v2Socket = z.discriminatedUnion("role", [idleHostSocket, pairedSocket, closedV2Socket]);
type V2Socket = z.infer<typeof v2Socket>;
type Pair = z.infer<typeof pairedSocket>;
const hostState = protocolBinding.extend(relayV2HostState);
type V2Host = z.infer<typeof hostState> & { version: 2 };
type ActiveHost = [WebSocket, V2Host];
type CloseReason = keyof typeof RELAY_V2_CLOSE;
type DialOutcome = "paired" | CloseReason;
interface PendingDial {
  socket: WebSocket;
  generation: string;
  linkGeneration: string;
  expiresAt: number;
  finish(outcome: DialOutcome): void;
}

function readSocket(socket: WebSocket): V2Socket {
  return v2Socket.parse(socket.deserializeAttachment());
}

function closeRetryable(socket: WebSocket, reason: CloseReason) {
  socket.close(RELAY_V2_CLOSE[reason], reason);
}

/** All decisions on live sockets and allocations are synchronous inside the Environment's DO. */
export class RelayV2Sockets {
  readonly #ctx: DurableObjectState;
  readonly #activeHost: () => ActiveHost | undefined;
  readonly #scheduleAlarm: (expiresAt: number) => Promise<void>;
  readonly #dials = new Map<string, PendingDial>();
  // An in-memory hint only. Hibernation drops it, and receipts change the
  // attachment on every frame, so the latest attachment remains authoritative.
  readonly #peers = new WeakMap<WebSocket, WebSocket>();

  constructor(
    ctx: DurableObjectState,
    activeHost: () => ActiveHost | undefined,
    scheduleAlarm: (expiresAt: number) => Promise<void>,
  ) {
    this.#ctx = ctx;
    this.#activeHost = activeHost;
    this.#scheduleAlarm = scheduleAlarm;
  }

  #sockets(): [WebSocket, V2Socket][] {
    return this.#ctx
      .getWebSockets(DATA_TAG)
      .filter((socket) => socket.readyState === WebSocket.OPEN)
      .map((socket) => [socket, readSocket(socket)]);
  }

  #upgrade(connection: V2Socket) {
    const { 0: client, 1: server } = new WebSocketPair();
    this.#ctx.acceptWebSocket(server, [DATA_TAG]);
    server.serializeAttachment(connection);
    return {
      server,
      response: new Response(null, {
        status: 101,
        webSocket: client,
        headers: { "Sec-WebSocket-Protocol": RELAY_PROTOCOL_V2 },
      }),
    };
  }

  reject(reason: CloseReason): Response {
    const { 0: client, 1: server } = new WebSocketPair();
    server.accept();
    closeRetryable(server, reason);
    return new Response(null, {
      status: 101,
      webSocket: client,
      headers: { "Sec-WebSocket-Protocol": RELAY_PROTOCOL_V2 },
    });
  }

  async admitClient(
    linkGeneration: string,
    unavailable: CloseReason,
    signal: AbortSignal,
  ): Promise<Response> {
    const host = this.#activeHost();
    const sockets = this.#sockets();
    const clients =
      this.#dials.size +
      sockets.filter(([, state]) => state.role === "v2-paired" && state.side === "client").length;
    const bound = host?.[1];
    if (
      !host ||
      !bound ||
      bound.linkGeneration !== linkGeneration ||
      clients >= MAX_RELAY_CHANNELS
    ) {
      return this.reject(clients >= MAX_RELAY_CHANNELS ? "relay_overloaded" : unavailable);
    }
    const { generation } = bound;
    const scope = { generation, linkGeneration };
    const idle = sockets.find(
      ([, state]) => state.role === "v2-pool" && state.generation === generation,
    );
    if (idle) {
      const { server, response } = this.#upgrade({ role: "v2-closed" });
      this.#pair(server, idle[0], scope);
      this.#ctx.waitUntil(this.refillPool(host));
      return response;
    }
    if (this.#dials.size >= RELAY_V2_DIAL_LIMIT) {
      return this.reject("relay_overloaded");
    }
    const ticket = crypto.randomUUID();
    const expiresAt = Date.now() + RELAY_V2_DIAL_TIMEOUT_MS;
    const { server, response } = this.#upgrade({ role: "v2-closed" });
    // Keep the 101 in its originating request until pairing. The timer and
    // Host claim can both progress while this request waits.
    let resolve!: (result: DialOutcome) => void;
    const completion = new Promise<DialOutcome>((done) => {
      resolve = done;
    });
    const finish = (result: DialOutcome) => {
      if (this.#dials.delete(ticket)) resolve(result);
    };
    this.#dials.set(ticket, { ...scope, socket: server, expiresAt, finish });
    const timer = setTimeout(() => finish("relay_dial_timeout"), RELAY_V2_DIAL_TIMEOUT_MS);
    const abort = () => finish("environment_offline");
    signal.addEventListener("abort", abort, { once: true });
    try {
      if (signal.aborted) abort();
      else host[0].send(RELAY_DIAL + ticket);
    } catch {
      finish("environment_offline");
    }
    const outcome = await completion;
    signal.removeEventListener("abort", abort);
    clearTimeout(timer);
    if (outcome === "paired") return response;
    server.close(1000, "Relay dial ended");
    return this.reject(outcome);
  }

  claim(ticket: string | null, linkGeneration: string): Response {
    const host = this.#activeHost();
    if (!host || host[1].linkGeneration !== linkGeneration || !isRelayId(ticket))
      return new Response(null, { status: 404 });
    const [control, registration] = host;
    const { generation, poolOffers = [] } = registration;
    const scope = { generation, linkGeneration };
    const now = Date.now();
    if (poolOffers.some((offer) => offer.ticket === ticket && offer.expiresAt > now)) {
      control.serializeAttachment({
        ...registration,
        poolOffers: poolOffers.filter((offer) => offer.ticket !== ticket),
      });
      return this.#upgrade({ ...scope, role: "v2-pool" }).response;
    }
    const dial = this.#dials.get(ticket);
    if (
      !dial ||
      dial.generation !== generation ||
      dial.linkGeneration !== linkGeneration ||
      dial.expiresAt <= now
    )
      return new Response(null, { status: 404 });
    const { server, response } = this.#upgrade({ role: "v2-closed" });
    dial.finish(this.#pair(dial.socket, server, scope) ? "paired" : "environment_offline");
    return response;
  }

  #pair(client: WebSocket, host: WebSocket, scope: z.infer<typeof protocolBinding>) {
    const pair: Omit<Pair, "side"> = {
      ...scope,
      role: "v2-paired",
      pairId: crypto.randomUUID(),
      pending: [],
    };
    client.serializeAttachment({ ...pair, side: "client" });
    host.serializeAttachment({ ...pair, side: "host" });
    this.#peers.set(client, host);
    this.#peers.set(host, client);
    try {
      host.send(RELAY_PAIRED);
      client.send(RELAY_PAIRED);
      return true;
    } catch {
      client.close(1011, "Relay peer unavailable");
      host.close(1011, "Relay peer unavailable");
      return false;
    }
  }

  async refillPool(host = this.#activeHost()): Promise<void> {
    if (!host) return;
    const [socket, registration] = host;
    const now = Date.now();
    const ready = this.#sockets().filter(
      ([, state]) => state.role === "v2-pool" && state.generation === registration.generation,
    ).length;
    const offers = (registration.poolOffers ?? []).filter(({ expiresAt }) => expiresAt > now);
    while (offers.length + ready < RELAY_V2_POOL_SIZE) {
      const ticket = crypto.randomUUID();
      try {
        socket.send(RELAY_POOL + ticket);
      } catch {
        break;
      }
      offers.push({ ticket, expiresAt: now + POOL_OFFER_TIMEOUT_MS });
    }
    socket.serializeAttachment({ ...registration, poolOffers: offers });
    for (const { expiresAt } of offers) await this.#scheduleAlarm(expiresAt);
  }

  retire(generation: string, reason: CloseReason) {
    for (const dial of this.#dials.values())
      if (dial.generation === generation) dial.finish(reason);
  }

  unlink(linkGeneration: string) {
    for (const dial of this.#dials.values())
      if (dial.linkGeneration === linkGeneration) dial.finish("environment_offline");
  }

  #peer(socket: WebSocket, state: Pair): [WebSocket, Pair] | undefined {
    const matches = (candidate: V2Socket): candidate is Pair =>
      candidate.role === "v2-paired" &&
      candidate.pairId === state.pairId &&
      candidate.side !== state.side &&
      candidate.generation === state.generation &&
      candidate.linkGeneration === state.linkGeneration;
    const cached = this.#peers.get(socket);
    if (cached?.readyState === WebSocket.OPEN) {
      const candidate = readSocket(cached);
      if (matches(candidate)) return [cached, candidate];
    }
    for (const [peer, candidate] of this.#sockets()) {
      if (!matches(candidate)) continue;
      this.#peers.set(socket, peer);
      this.#peers.set(peer, socket);
      return [peer, candidate];
    }
  }

  message(socket: WebSocket, state: V2Socket, data: string | ArrayBuffer) {
    const paired = state.role === "v2-paired" && this.#peer(socket, state);
    if (!paired || state.role !== "v2-paired") {
      socket.close(1008, "Relay peer unavailable");
      return;
    }
    const [peer, remote] = paired;
    try {
      if (typeof data === "string") {
        const expected = remote.pending[0];
        if (!expected || data !== RELAY_DATA_RECEIPT + expected.receipt) {
          socket.close(1008, "Invalid relay receipt");
          return;
        }
        peer.serializeAttachment({ ...remote, pending: remote.pending.slice(1) });
        peer.send(RELAY_DATA_RECEIVED);
        return;
      }
      if (!data.byteLength || data.byteLength > RELAY_V2_MAX_FRAME) {
        socket.close(1008, "Invalid relay frame");
        return;
      }
      const pendingBytes = state.pending.reduce((total, item) => total + item.bytes, 0);
      if (
        state.pending.length >= RELAY_V2_WINDOW_FRAMES ||
        pendingBytes + data.byteLength > RELAY_V2_WINDOW_BYTES
      ) {
        closeRetryable(socket, "relay_overloaded");
        return;
      }
      const receipt = crypto.randomUUID();
      socket.serializeAttachment({
        ...state,
        pending: [...state.pending, { receipt, bytes: data.byteLength }],
      });
      peer.send(data);
      peer.send(RELAY_DATA_RECEIPT + receipt);
    } catch {
      socket.close(1011, "Relay peer unavailable");
    }
  }

  async release(socket: WebSocket, state: V2Socket) {
    if (state.role === "v2-paired")
      this.#peer(socket, state)?.[0].close(1000, "Relay connection closed");
    if (state.role === "v2-pool") {
      const host = this.#activeHost();
      if (host?.[1].generation === state.generation) await this.refillPool(host);
    }
  }
}
