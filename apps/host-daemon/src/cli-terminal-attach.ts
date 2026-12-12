import type { TerminalReference } from "@sigo/terminals/contract";
import { WebSocket } from "ws";

import {
  CLI_TERMINAL_ATTACH_FEATURE,
  CLI_TERMINAL_ATTACH_WRITE_FEATURE,
  terminalAttachCallSchema,
  type TerminalAttachCall,
  type TerminalAttachStatus,
} from "./cli-terminal-attach-contract.ts";
import { AttachRecords } from "./cli-terminal-relay.ts";
import { sendTerminalSocket, terminalSocketMessages } from "./cli-terminal-socket.ts";
import type { NativeCaller } from "./native-caller.ts";
import type { createRemoteComputers } from "./remote-computer.ts";
import type { TerminalDataChannels } from "./terminal-data-channel.ts";
import type { WorkbenchAccess } from "./workbench.ts";

type AdmissionResult =
  | Extract<TerminalAttachStatus, { kind: "approval_required" }>
  | { kind: "error"; code: "caller_identity_unavailable" | "approval_unavailable" };

interface AttachOptions {
  dataChannels: TerminalDataChannels;
  environmentId: string;
  remote: ReturnType<typeof createRemoteComputers>;
  allowWrites: () => boolean;
  watchCore: WorkbenchAccess["watch"];
  shutdown: AbortSignal;
  admit?: (
    caller: NativeCaller,
    target: TerminalReference,
    take: (signal: AbortSignal) => Promise<void>,
    signal: AbortSignal,
  ) => Promise<void | AdmissionResult>;
}

type Attachment = (peer: WebSocket, caller: NativeCaller) => void;

function parseCall(bytes: Buffer): TerminalAttachCall | undefined {
  if (bytes.length > 8192) return;
  try {
    return terminalAttachCallSchema.parse(JSON.parse(bytes.toString("utf8")));
  } catch {
    // An invalid call is rejected before any workbench or Relay access.
    return;
  }
}

function sendStatus(peer: WebSocket, status: TerminalAttachStatus) {
  return sendTerminalSocket(peer, JSON.stringify(status));
}

export function createCliTerminalAttach(options: AttachOptions): Attachment {
  return (peer, caller) => {
    const lifetime = new AbortController();
    const signal = AbortSignal.any([options.shutdown, lifetime.signal]);
    const handshake = setTimeout(() => peer.terminate(), 8_000).unref();
    peer.once("close", () => lifetime.abort());
    const abort = () => peer.terminate();
    signal.addEventListener("abort", abort, { once: true });
    const messages = terminalSocketMessages(peer, signal);
    void (async () => {
      const first = await messages.next();
      clearTimeout(handshake);
      if (first.done) return;
      const call = !first.value.binary && parseCall(first.value.bytes);
      if (
        !call ||
        (call.scope === "owner" && call.reference.environmentId !== options.environmentId)
      )
        return sendStatus(peer, { kind: "error", code: "invalid_request" });
      if (call.scope === "owner") await serveLocal(options, peer, call, messages, signal);
      else await serveRemote(options, peer, caller, call, messages, signal);
    })()
      .catch(() => peer.terminate())
      .finally(async () => {
        clearTimeout(handshake);
        signal.removeEventListener("abort", abort);
        await messages.return(undefined);
        peer.close();
      });
  };
}

type Messages = ReturnType<typeof terminalSocketMessages>;

async function serveLocal(
  options: AttachOptions,
  peer: WebSocket,
  call: Extract<TerminalAttachCall, { scope: "owner" }>,
  messages: Messages,
  signal: AbortSignal,
) {
  const active = () => !signal.aborted;
  const records = new AttachRecords(call.reference);
  let draining = Promise.resolve();
  const channel = options.dataChannels.open(
    {
      controlScopeId: `native:${call.clientId}`,
      holder: () => ({ kind: "computer" }),
      active,
      mayControl: active,
      authorize: () => undefined,
      watch: options.watchCore,
    },
    {
      send(bytes) {
        draining = sendTerminalSocket(peer, bytes).catch(() => peer.terminate());
        return peer.bufferedAmount;
      },
      drained: () => draining,
      close: (reason) => peer.close(reason === "protocol_error" ? 1002 : 1000, reason),
    },
  );
  try {
    for await (const { binary, bytes } of messages) {
      if (!binary) throw new Error("Expected terminal records.");
      records.decode(bytes);
      channel.receive(bytes);
    }
  } finally {
    channel.close();
  }
}

async function serveRemote(
  options: AttachOptions,
  peer: WebSocket,
  caller: NativeCaller,
  call: Extract<TerminalAttachCall, { scope: "remote" }>,
  messages: Messages,
  signal: AbortSignal,
) {
  const connection = await options.remote.withPeer(call.target, signal, async (ready) => {
    const { hello, peer, session } = ready;
    if (hello.result.kind === "incompatible")
      return { kind: "error" as const, code: hello.result.action };
    if (!hello.daemon.features.includes(CLI_TERMINAL_ATTACH_FEATURE))
      return { kind: "error" as const, code: "update_daemon" as const };
    return {
      stream: await peer.withSignal(signal).terminalRecords(session),
      writable: hello.daemon.features.includes(CLI_TERMINAL_ATTACH_WRITE_FEATURE),
    };
  });
  if (connection.kind !== undefined) return sendStatus(peer, connection);
  const { stream, writable } = connection;
  const tunnel = new AbortController();
  const active = AbortSignal.any([signal, tunnel.signal]);
  const records = new AttachRecords(call.reference);
  let admitted = false;
  let pending = false;
  async function upstream() {
    for await (const { binary, bytes } of messages) {
      if (!binary) throw new Error("Expected terminal records.");
      const record = records.decode(bytes);
      if (record.kind === "take") {
        if (!writable || !options.allowWrites()) {
          await sendStatus(peer, { kind: "error", code: "remote_write_disabled" });
          return;
        }
        if (pending) throw new Error("A terminal takeover is awaiting approval.");
        pending = true;
        admitted = false;
        const take = async (execution: AbortSignal) => {
          execution.throwIfAborted();
          active.throwIfAborted();
          if (!options.allowWrites() || peer.readyState !== WebSocket.OPEN)
            throw new Error("The terminal attachment no longer permits takeover.");
          await stream.send(bytes);
          admitted = true;
          pending = false;
        };
        // Explicitly enabled deployments keep working before SIGO-707 installs approval admission.
        const result = options.admit
          ? await options.admit(caller, call.reference, take, active)
          : await take(active);
        if (result) {
          await sendStatus(peer, result);
          if (result.kind === "error") return;
        }
        continue;
      }
      if (
        (record.kind === "input" || record.kind === "resize") &&
        (!admitted || !options.allowWrites())
      )
        throw new Error("Terminal control has not been admitted.");
      await stream.send(bytes);
    }
  }
  async function downstream() {
    for await (const bytes of stream.body) await sendTerminalSocket(peer, bytes);
  }
  try {
    await Promise.race([upstream(), downstream()]);
  } finally {
    tunnel.abort();
    stream.close();
    peer.close();
  }
}
