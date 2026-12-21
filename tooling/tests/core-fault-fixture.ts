import { once } from "node:events";
import { mkdirSync, rmSync } from "node:fs";
import { createConnection, createServer, type Socket } from "node:net";
import { dirname } from "node:path";

// SIGO-255 shared isolated fault fixture (created in SIGO-256, reused by Stages 2-6):
// Places a transparent Unix socket fault proxy in front of a real isolated `hc` socket or protocol fixture socket:
// - Automatically tracks plain / framed mode switching per connection (`hello` negotiating `framed: true` switches to 9-byte frame headers).
// - Terminal data channels (`channel >= 1`) pass through with zero delay so real terminal screens and probe input are unaffected.
// - Control channel (`channel === 0` or plain JSON-RPC) injects controllable faults by method name: holding replies (to verify per-RPC timeouts and late-reply drops),
//   delaying replies, dropping receipts (reserved for SIGO-260), and actively closing connections (reserved for SIGO-257).

const HEADER_BYTES = 9;
const DATA_KIND = 0;
const CLOSE_KIND = 2;

function encodeProxyFrame(channel: number, kind: number, payload: Buffer): Buffer {
  const frame = Buffer.allocUnsafe(HEADER_BYTES + payload.length);
  frame.writeUInt32LE(channel, 0);
  frame.writeUInt8(kind, 4);
  frame.writeUInt32LE(payload.length, 5);
  payload.copy(frame, HEADER_BYTES);
  return frame;
}

interface HoldRule {
  kind: "hold";
  notifyHeld: () => void;
  setRelease: (fn: () => void) => void;
}

interface DelayRule {
  kind: "delay";
  delayMs: number;
  notifyStarted: () => void;
  notifyDelivered: () => void;
}

interface DropRule {
  kind: "drop";
  notifyDropped: () => void;
}

type ReplyRule = HoldRule | DelayRule | DropRule;

export interface CoreFaultProxyStats {
  connections: number;
  framedConnections: number;
  activeConnections: number;
  activeControlConnections: number;
  activeTerminalConnections: number;
  activeEventChannels: number;
  eventChannelsPerConnection: number[];
  methodCounts: Record<string, number>;
}

export interface CoreFaultProxy {
  readonly socketPath: string;
  /** Hold the next reply for the specified RPC method until `release()` releases it as a late reply. */
  holdNextReply(method: string): {
    readonly held: Promise<void>;
    release(): void;
  };
  /** Delay forwarding one terminal attach, before core can provide screen data. */
  holdNextTerminalAttach(address: string): { readonly held: Promise<void>; release(): void };
  /** Continuously hold all replies for the specified RPC method until `release()` releases them as late replies and restores normal forwarding. */
  holdMethod(method: string): {
    readonly firstHeld: Promise<void>;
    heldCount(): number;
    release(): void;
  };
  /** Delay the next reply for the specified RPC method by `delayMs` milliseconds before forwarding. */
  delayNextReply(
    method: string,
    delayMs: number,
  ): {
    readonly started: Promise<void>;
    readonly delivered: Promise<void>;
  };
  /** Drop the next reply for the specified RPC method (for write receipt loss scenarios). */
  dropNextReply(method: string): Promise<void>;
  /** Freeze/unfreeze all control channel replies (including hello handshake) to simulate an unresponsive freeze fault. */
  setFreezeControl(frozen: boolean): void;
  /** Refuse incoming connections while testing a sustained link outage. */
  setAcceptConnections(accept: boolean): void;
  /** Override `core.id` in the hello handshake reply (to verify reconnect identity-change detection). */
  overrideCoreId(coreId: string | undefined): void;
  /** Actively close all current proxied connections (to verify disconnect reconnect). */
  closeAllConnections(): void;
  /** Close framed event channels, optionally only on connections that sent the specified RPC. */
  closeEventStreams(usingMethod?: string): number;
  /** Close only Terminal attach channels for the given address. */
  closeTerminalStreams(address: string): number;
  /** Inject a missed snapshot into event channels, optionally scoped to connections that sent an RPC. */
  injectMissedSnapshot(params: { seq: number; terminals: unknown[] }, usingMethod?: string): number;
  /** Inject an event delta into event channels, optionally scoped to connections that sent an RPC. */
  injectEventNotification(
    params: { seq: number; type: string; terminal: string; data?: unknown },
    usingMethod?: string,
  ): number;
  stats(): CoreFaultProxyStats;
  stop(): Promise<void>;
}

function parseJsonSafe(buffer: Buffer): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(buffer.toString());
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export interface CoreRpcTiming {
  connection: number;
  id: number;
  method: string;
  phase: "request" | "response";
  at: number;
}

export async function startCoreFaultProxy(
  upstreamSocketPath: string,
  proxySocketPath: string,
  onTiming?: (timing: CoreRpcTiming) => void,
): Promise<CoreFaultProxy> {
  mkdirSync(dirname(proxySocketPath), { recursive: true, mode: 0o700 });
  rmSync(proxySocketPath, { force: true });

  const rules = new Map<string, ReplyRule[]>();
  const heldAttaches = new Map<string, HoldRule>();
  const continuousHolds = new Map<
    string,
    {
      notifyFirstHeld: () => void;
      notified: boolean;
      releases: (() => void)[];
    }
  >();
  const sockets = new Set<Socket>();
  const activeEventChannels = new Set<{
    client: Socket;
    upstream: Socket;
    channel: number;
  }>();
  const activeTerminalStreams = new Set<{
    address: string;
    client: Socket;
    upstream: Socket;
    channel: number | undefined;
    framed: boolean;
  }>();
  const streamSockets = new Set<Socket>();
  const connectionMethods = new Map<Socket, Set<string>>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const methodCounts: Record<string, number> = {};
  let connections = 0;
  let framedConnections = 0;
  let freezeControl = false;
  let acceptConnections = true;
  let overriddenCoreId: string | undefined;

  function eventChannels(usingMethod?: string) {
    return [...activeEventChannels].filter(
      ({ client }) => usingMethod === undefined || connectionMethods.get(client)?.has(usingMethod),
    );
  }

  function enqueueRule(method: string, rule: ReplyRule) {
    const list = rules.get(method) ?? [];
    list.push(rule);
    rules.set(method, list);
  }

  function dequeueRule(method: string): ReplyRule | undefined {
    const list = rules.get(method);
    if (!list || list.length === 0) return undefined;
    const rule = list.shift();
    if (list.length === 0) rules.delete(method);
    return rule;
  }

  const server = createServer((client) => {
    if (!acceptConnections) {
      client.destroy();
      return;
    }
    connections += 1;
    const connection = connections;
    const upstream = createConnection({ path: upstreamSocketPath });
    sockets.add(client);
    sockets.add(upstream);
    const observedMethods = new Set<string>();
    connectionMethods.set(client, observedMethods);

    let clientFramed = false;
    let upstreamFramed = false;
    let clientBuf: Buffer = Buffer.alloc(0);
    let upstreamBuf: Buffer = Buffer.alloc(0);
    const pendingMethods = new Map<number, string>();
    const pendingAttachAddresses = new Map<number, string>();
    const pendingToUpstream: Buffer[] = [];
    let upstreamReady = false;

    const cleanup = () => {
      sockets.delete(client);
      sockets.delete(upstream);
      streamSockets.delete(client);
      connectionMethods.delete(client);
      for (const entry of activeEventChannels) {
        if (entry.client === client || entry.upstream === upstream) {
          activeEventChannels.delete(entry);
        }
      }
      for (const entry of activeTerminalStreams) {
        if (entry.client === client || entry.upstream === upstream) {
          activeTerminalStreams.delete(entry);
        }
      }
      if (!client.destroyed) client.destroy();
      if (!upstream.destroyed) upstream.destroy();
    };

    client.on("error", cleanup);
    upstream.on("error", cleanup);
    client.once("close", cleanup);
    upstream.once("close", cleanup);

    const sendToUpstream = (chunk: Buffer) => {
      if (upstream.destroyed) return;
      if (!upstreamReady) {
        pendingToUpstream.push(chunk);
        return;
      }
      upstream.write(chunk);
    };

    const sendToClient = (chunk: Buffer) => {
      if (!client.destroyed) client.write(chunk);
    };

    upstream.once("connect", () => {
      upstreamReady = true;
      for (const buffered of pendingToUpstream.splice(0)) {
        if (!upstream.destroyed) upstream.write(buffered);
      }
    });

    const forwardRequest = (raw: Buffer, payload: Buffer) => {
      const msg = parseJsonSafe(payload);
      if (!msg || typeof msg["method"] !== "string") return sendToUpstream(raw);
      const method = msg["method"];
      observedMethods.add(method);
      methodCounts[method] = (methodCounts[method] ?? 0) + 1;
      if (typeof msg["id"] === "number") {
        const id = msg["id"];
        pendingMethods.set(id, method);
        if (onTiming)
          onTiming({
            connection,
            id,
            method,
            phase: "request",
            at: Number(process.hrtime.bigint()) / 1e9,
          });
      }
      if (
        method === "terminal.attach" &&
        typeof msg["params"] === "object" &&
        msg["params"] !== null &&
        typeof (msg["params"] as Record<string, unknown>)["terminal"] === "string"
      ) {
        const address = (msg["params"] as Record<string, unknown>)["terminal"] as string;
        const recordAttach = () => {
          streamSockets.add(client);
          if (clientFramed && typeof msg["id"] === "number") {
            pendingAttachAddresses.set(msg["id"], address);
          } else {
            activeTerminalStreams.add({
              address,
              client,
              upstream,
              channel: undefined,
              framed: false,
            });
          }
        };
        const hold = heldAttaches.get(address);
        if (hold) {
          heldAttaches.delete(address);
          hold.setRelease(() => {
            if (client.destroyed) return;
            recordAttach();
            sendToUpstream(raw);
          });
          hold.notifyHeld();
          return;
        }
        recordAttach();
      }
      sendToUpstream(raw);
    };

    const forwardControlReply = (raw: Buffer, payload: Buffer) => {
      if (freezeControl) return;
      const msg = parseJsonSafe(payload);
      const id = typeof msg?.["id"] === "number" ? msg["id"] : undefined;
      const method = id !== undefined ? pendingMethods.get(id) : undefined;
      if (id !== undefined && method !== undefined) {
        pendingMethods.delete(id);
        if (onTiming)
          onTiming({
            connection,
            id,
            method,
            phase: "response",
            at: Number(process.hrtime.bigint()) / 1e9,
          });
      }

      // If the hello handshake reply negotiates framed: true, switch parser state on both sides before sending to the client,
      // ensuring the client's very first post-handshake frame is parsed as framed.
      if (method === "hello") {
        const result = msg?.["result"];
        const negotiatedFramed =
          typeof result === "object" &&
          result !== null &&
          "framed" in result &&
          (result as Record<string, unknown>)["framed"] === true;
        if (negotiatedFramed) {
          clientFramed = true;
          upstreamFramed = true;
          framedConnections += 1;
        }
        if (
          overriddenCoreId &&
          msg &&
          typeof result === "object" &&
          result !== null &&
          "core" in result &&
          typeof (result as Record<string, unknown>)["core"] === "object" &&
          (result as Record<string, unknown>)["core"] !== null
        ) {
          const rewritten = {
            ...msg,
            result: {
              ...(result as Record<string, unknown>),
              core: {
                ...((result as Record<string, unknown>)["core"] as Record<string, unknown>),
                id: overriddenCoreId,
              },
            },
          };
          sendToClient(Buffer.from(JSON.stringify(rewritten) + "\n"));
          return;
        }
        sendToClient(raw);
        return;
      }

      if (method === "terminal.attach" && id !== undefined) {
        const attachAddr = pendingAttachAddresses.get(id);
        pendingAttachAddresses.delete(id);
        const result = msg?.["result"];
        const attachChannel =
          clientFramed &&
          typeof result === "object" &&
          result !== null &&
          "channel" in result &&
          typeof (result as Record<string, unknown>)["channel"] === "number"
            ? ((result as Record<string, unknown>)["channel"] as number)
            : undefined;
        if (attachAddr && attachChannel !== undefined && attachChannel >= 1) {
          activeTerminalStreams.add({
            address: attachAddr,
            client,
            upstream,
            channel: attachChannel,
            framed: true,
          });
        }
      }

      if (method === "events.subscribe" && clientFramed) {
        const result = msg?.["result"];
        const eventChannel =
          typeof result === "object" &&
          result !== null &&
          "channel" in result &&
          typeof (result as Record<string, unknown>)["channel"] === "number"
            ? ((result as Record<string, unknown>)["channel"] as number)
            : undefined;
        if (eventChannel !== undefined && eventChannel >= 1) {
          activeEventChannels.add({ client, upstream, channel: eventChannel });
        }
      }

      const continuous = method ? continuousHolds.get(method) : undefined;
      if (continuous) {
        let released = false;
        continuous.releases.push(() => {
          if (released) return;
          released = true;
          sendToClient(raw);
        });
        if (!continuous.notified) {
          continuous.notified = true;
          continuous.notifyFirstHeld();
        }
        return;
      }

      const rule = method ? dequeueRule(method) : undefined;
      if (!rule) {
        sendToClient(raw);
        return;
      }

      if (rule.kind === "drop") {
        rule.notifyDropped();
        return;
      }

      if (rule.kind === "hold") {
        let released = false;
        rule.setRelease(() => {
          if (released) return;
          released = true;
          sendToClient(raw);
        });
        rule.notifyHeld();
        return;
      }

      rule.notifyStarted();
      const timer = setTimeout(() => {
        timers.delete(timer);
        sendToClient(raw);
        rule.notifyDelivered();
      }, rule.delayMs);
      timers.add(timer);
    };

    client.on("data", (chunk: Buffer) => {
      clientBuf = clientBuf.length > 0 ? Buffer.concat([clientBuf, chunk]) : chunk;
      while (clientBuf.length > 0) {
        if (clientFramed) {
          if (clientBuf.length < HEADER_BYTES) return;
          const channel = clientBuf.readUInt32LE(0);
          const kind = clientBuf.readUInt8(4);
          const length = clientBuf.readUInt32LE(5);
          if (clientBuf.length < HEADER_BYTES + length) return;
          const raw = clientBuf.subarray(0, HEADER_BYTES + length);
          const payload = clientBuf.subarray(HEADER_BYTES, HEADER_BYTES + length);
          clientBuf = clientBuf.subarray(HEADER_BYTES + length);
          if (channel === 0 && kind === DATA_KIND) {
            forwardRequest(raw, payload);
            continue;
          }
          if (kind === CLOSE_KIND) {
            for (const entry of activeEventChannels) {
              if (entry.client === client && entry.channel === channel) {
                activeEventChannels.delete(entry);
              }
            }
            for (const entry of activeTerminalStreams) {
              if (entry.client === client && entry.channel === channel) {
                activeTerminalStreams.delete(entry);
              }
            }
          }
          sendToUpstream(raw);
        } else {
          const newline = clientBuf.indexOf(10);
          if (newline < 0) return;
          const raw = clientBuf.subarray(0, newline + 1);
          const payload = clientBuf.subarray(0, newline);
          clientBuf = clientBuf.subarray(newline + 1);
          forwardRequest(raw, payload);
        }
      }
    });

    upstream.on("data", (chunk: Buffer) => {
      upstreamBuf = upstreamBuf.length > 0 ? Buffer.concat([upstreamBuf, chunk]) : chunk;
      while (upstreamBuf.length > 0) {
        if (upstreamFramed) {
          if (upstreamBuf.length < HEADER_BYTES) return;
          const channel = upstreamBuf.readUInt32LE(0);
          const kind = upstreamBuf.readUInt8(4);
          const length = upstreamBuf.readUInt32LE(5);
          if (upstreamBuf.length < HEADER_BYTES + length) return;
          const raw = upstreamBuf.subarray(0, HEADER_BYTES + length);
          const payload = upstreamBuf.subarray(HEADER_BYTES, HEADER_BYTES + length);
          upstreamBuf = upstreamBuf.subarray(HEADER_BYTES + length);
          if (channel === 0 && kind === DATA_KIND) {
            forwardControlReply(raw, payload);
          } else {
            if (kind === CLOSE_KIND) {
              for (const entry of activeEventChannels) {
                if (entry.upstream === upstream && entry.channel === channel) {
                  activeEventChannels.delete(entry);
                }
              }
              for (const entry of activeTerminalStreams) {
                if (entry.upstream === upstream && entry.channel === channel) {
                  activeTerminalStreams.delete(entry);
                }
              }
            }
            // Non-zero channels (terminal output/resize/close and event pushes) pass through with zero delay.
            sendToClient(raw);
          }
        } else {
          const newline = upstreamBuf.indexOf(10);
          if (newline < 0) return;
          const raw = upstreamBuf.subarray(0, newline + 1);
          const payload = upstreamBuf.subarray(0, newline);
          upstreamBuf = upstreamBuf.subarray(newline + 1);
          forwardControlReply(raw, payload);
        }
      }
    });
  });

  server.listen(proxySocketPath);
  await once(server, "listening");

  return {
    socketPath: proxySocketPath,
    holdNextTerminalAttach(address) {
      let notifyHeld = () => {};
      const held = new Promise<void>((resolve) => {
        notifyHeld = resolve;
      });
      let release: (() => void) | undefined;
      const rule: HoldRule = {
        kind: "hold",
        notifyHeld,
        setRelease(fn) {
          release = fn;
        },
      };
      heldAttaches.set(address, rule);
      return {
        held,
        release() {
          if (heldAttaches.get(address) === rule) heldAttaches.delete(address);
          const forward = release;
          release = undefined;
          forward?.();
        },
      };
    },
    holdNextReply(method: string) {
      let notifyHeld = () => {};
      const held = new Promise<void>((resolve) => {
        notifyHeld = resolve;
      });
      let releaseFn: (() => void) | undefined;
      let releasedBeforeHold = false;
      enqueueRule(method, {
        kind: "hold",
        notifyHeld,
        setRelease(fn) {
          releaseFn = fn;
          if (releasedBeforeHold) fn();
        },
      });
      return {
        held,
        release() {
          if (releaseFn) releaseFn();
          else releasedBeforeHold = true;
        },
      };
    },
    holdMethod(method: string) {
      let notifyFirstHeld = () => {};
      const firstHeld = new Promise<void>((resolve) => {
        notifyFirstHeld = resolve;
      });
      const state = {
        notifyFirstHeld,
        notified: false,
        releases: [] as (() => void)[],
      };
      continuousHolds.set(method, state);
      return {
        firstHeld,
        heldCount() {
          return state.releases.length;
        },
        release() {
          if (continuousHolds.get(method) === state) continuousHolds.delete(method);
          for (const fn of state.releases.splice(0)) fn();
        },
      };
    },
    delayNextReply(method: string, delayMs: number) {
      let notifyStarted = () => {};
      let notifyDelivered = () => {};
      const started = new Promise<void>((resolve) => {
        notifyStarted = resolve;
      });
      const delivered = new Promise<void>((resolve) => {
        notifyDelivered = resolve;
      });
      enqueueRule(method, {
        kind: "delay",
        delayMs,
        notifyStarted,
        notifyDelivered,
      });
      return { started, delivered };
    },
    dropNextReply(method: string) {
      return new Promise<void>((resolve) => {
        enqueueRule(method, { kind: "drop", notifyDropped: resolve });
      });
    },
    setFreezeControl(frozen: boolean) {
      freezeControl = frozen;
    },
    setAcceptConnections(accept: boolean) {
      acceptConnections = accept;
    },
    overrideCoreId(coreId: string | undefined) {
      overriddenCoreId = coreId;
    },
    closeAllConnections() {
      activeEventChannels.clear();
      activeTerminalStreams.clear();
      streamSockets.clear();
      connectionMethods.clear();
      for (const socket of sockets) socket.destroy();
      sockets.clear();
    },
    closeTerminalStreams(address: string) {
      let closedCount = 0;
      for (const entry of activeTerminalStreams) {
        if (entry.address !== address) continue;
        activeTerminalStreams.delete(entry);
        if (entry.framed && entry.channel !== undefined) {
          const frame = encodeProxyFrame(entry.channel, CLOSE_KIND, Buffer.alloc(0));
          if (!entry.client.destroyed) {
            entry.client.write(frame);
            closedCount += 1;
          }
          if (!entry.upstream.destroyed) {
            entry.upstream.write(frame);
          }
        } else {
          if (!entry.client.destroyed) {
            entry.client.destroy();
            closedCount += 1;
          }
          if (!entry.upstream.destroyed) {
            entry.upstream.destroy();
          }
        }
      }
      return closedCount;
    },
    closeEventStreams(usingMethod) {
      let closedCount = 0;
      for (const entry of eventChannels(usingMethod)) {
        activeEventChannels.delete(entry);
        const frame = encodeProxyFrame(entry.channel, CLOSE_KIND, Buffer.alloc(0));
        if (!entry.client.destroyed) {
          entry.client.write(frame);
          closedCount += 1;
        }
        if (!entry.upstream.destroyed) {
          entry.upstream.write(frame);
        }
      }
      return closedCount;
    },
    injectMissedSnapshot(params, usingMethod) {
      // hc's event channel is a line-delimited JSON byte stream: injected messages must also end with a newline.
      const payload = Buffer.from(
        `${JSON.stringify({ jsonrpc: "2.0", method: "missed", params })}\n`,
      );
      let count = 0;
      for (const entry of eventChannels(usingMethod)) {
        if (entry.client.destroyed) continue;
        entry.client.write(encodeProxyFrame(entry.channel, DATA_KIND, payload));
        count += 1;
      }
      return count;
    },
    injectEventNotification(params, usingMethod) {
      // hc's event channel is a line-delimited JSON byte stream: injected messages must also end with a newline.
      const payload = Buffer.from(
        `${JSON.stringify({ jsonrpc: "2.0", method: "event", params })}\n`,
      );
      let count = 0;
      for (const entry of eventChannels(usingMethod)) {
        if (entry.client.destroyed) continue;
        entry.client.write(encodeProxyFrame(entry.channel, DATA_KIND, payload));
        count += 1;
      }
      return count;
    },
    stats() {
      const terminalClients = new Set<Socket>();
      for (const socket of streamSockets) {
        if (!socket.destroyed) terminalClients.add(socket);
      }
      for (const entry of activeTerminalStreams) {
        if (!entry.client.destroyed) terminalClients.add(entry.client);
      }
      const activeClients = new Set<Socket>();
      for (const socket of sockets) {
        if (!socket.destroyed) activeClients.add(socket);
      }
      // Each client connection corresponds to a client + upstream pair in the sockets set.
      const activeConnections = Math.floor(activeClients.size / 2);
      const activeControlConnections = Math.max(0, activeConnections - terminalClients.size);
      const eventCounts = new Map<Socket, number>();
      for (const { client } of activeEventChannels) {
        eventCounts.set(client, (eventCounts.get(client) ?? 0) + 1);
      }
      return {
        connections,
        framedConnections,
        activeConnections,
        activeControlConnections,
        activeTerminalConnections: terminalClients.size,
        activeEventChannels: activeEventChannels.size,
        eventChannelsPerConnection: [...eventCounts.values()].sort((left, right) => left - right),
        methodCounts: { ...methodCounts },
      };
    },
    async stop() {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      for (const socket of sockets) socket.destroy();
      sockets.clear();
      const closed = once(server, "close");
      server.close();
      await closed;
      rmSync(proxySocketPath, { force: true });
    },
  };
}
