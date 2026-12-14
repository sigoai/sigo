// Chunked terminal file transfer to a local or machine-target core.
import { randomBytes } from "node:crypto";
import { createConnection } from "node:net";

import { CoreIdentityChangedError, CoreProtocolError, CoreRpcError } from "./errors.ts";
import { CoreReader, FRAME_KIND, encodeFrame, encodeJsonRpcRequest, readReply } from "./framing.ts";
import { RPC_TIMEOUT_MS, helloFramed } from "./handshake.ts";

const { DATA } = FRAME_KIND;

export interface LandedTerminalFile {
  path: string;
  foreground: string | undefined;
}

function terminalForeground(foreground: unknown): string | undefined {
  if (
    typeof foreground === "object" &&
    foreground &&
    "name" in foreground &&
    typeof foreground.name === "string"
  )
    return foreground.name;
}

export interface CoreFileTransfer {
  chunk(offset: number, data: Buffer): Promise<void>;
  finish(): Promise<LandedTerminalFile>;
  close(): void;
}

/** Chunked upload over a dedicated connection. Tells core to discard any incomplete transfer before closing. */
export async function openCoreFileTransfer(
  path: string,
  coreId: string,
  address: string,
  name: string,
  bytes: number,
  expected: { pid: number; createdMs: number },
  signal: AbortSignal,
): Promise<CoreFileTransfer> {
  signal.throwIfAborted();
  const socket = createConnection({ path });
  const reader = new CoreReader(socket);
  const transfer = randomBytes(16).toString("hex");
  let id = 1;
  let begun = false;
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    signal.removeEventListener("abort", close);
    if (begun && !socket.destroyed) {
      socket.end(
        encodeFrame(
          0,
          DATA,
          Buffer.from(encodeJsonRpcRequest(++id, "terminal.put_abort", { transfer })),
        ),
      );
    } else socket.destroy();
  }
  signal.addEventListener("abort", close, { once: true });
  socket.setTimeout(RPC_TIMEOUT_MS, () => socket.destroy());
  async function call(method: string, params: object) {
    signal.throwIfAborted();
    if (closed) throw new CoreProtocolError("Core file transfer is closed.");
    const requestId = ++id;
    socket.write(
      encodeFrame(0, DATA, Buffer.from(encodeJsonRpcRequest(requestId, method, params))),
    );
    const reply = await reader.frame();
    if (reply?.channel !== 0 || reply.kind !== DATA)
      throw new CoreProtocolError("Missing core file reply.");
    signal.throwIfAborted();
    return readReply(reply.data, requestId);
  }
  async function instance() {
    const value = await call("terminal.get", { terminal: address });
    if (
      !value ||
      typeof value !== "object" ||
      !("state" in value) ||
      value.state !== "live" ||
      !("created_ms" in value) ||
      value.created_ms !== expected.createdMs ||
      !("pid" in value) ||
      value.pid !== expected.pid
    )
      throw new CoreProtocolError("Terminal is unavailable for file transfer.");
    return terminalForeground("foreground" in value ? value.foreground : undefined);
  }
  try {
    if ((await helloFramed(socket, reader)).id !== coreId) throw new CoreIdentityChangedError();
    await instance();
    begun = true;
    const reply = await call("terminal.put_begin", { terminal: address, name, bytes, transfer });
    if (
      !reply ||
      typeof reply !== "object" ||
      !("transfer" in reply) ||
      reply.transfer !== transfer
    )
      throw new CoreProtocolError("Invalid core file begin reply.");
    socket.setTimeout(0);
    return {
      async chunk(offset: number, data: Buffer) {
        socket.setTimeout(RPC_TIMEOUT_MS);
        const reply = await call("terminal.put_chunk", {
          transfer,
          offset,
          data: data.toString("base64"),
        });
        if (
          !reply ||
          typeof reply !== "object" ||
          !("bytes" in reply) ||
          reply.bytes !== offset + data.byteLength
        )
          throw new CoreProtocolError("Invalid core file chunk reply.");
        socket.setTimeout(0);
      },
      async finish() {
        socket.setTimeout(RPC_TIMEOUT_MS);
        await instance();
        const reply = await call("terminal.put_finish", { transfer });
        begun = false;
        if (
          !reply ||
          typeof reply !== "object" ||
          !("bytes" in reply) ||
          reply.bytes !== bytes ||
          !("path" in reply) ||
          typeof reply.path !== "string"
        )
          throw new CoreProtocolError("Invalid core file finish reply.");
        return { path: reply.path, foreground: await instance() };
      },
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}

/** Host core's terminal.put forwards chunks over the configured machine connection so the target core saves the file. */
export async function putMachineTerminalFile(
  socketPath: string,
  route: {
    hostCoreId: string;
    coreId: string;
    machineName: string;
    address: string;
    pid: number;
    createdMs: number;
  },
  name: string,
  bytes: Buffer,
  signal: AbortSignal,
): Promise<LandedTerminalFile | undefined> {
  signal.throwIfAborted();
  const socket = createConnection({ path: socketPath, signal });
  const reader = new CoreReader(socket);
  const terminal = `${route.coreId}/${route.address}`;
  const address = `${route.machineName}/${route.address}`;
  async function call(id: number, method: string, params: object) {
    signal.throwIfAborted();
    socket.write(encodeFrame(0, DATA, Buffer.from(encodeJsonRpcRequest(id, method, params))));
    const reply = await reader.frame();
    if (reply?.channel !== 0 || reply.kind !== DATA)
      throw new CoreProtocolError("Missing core file reply.");
    signal.throwIfAborted();
    return readReply(reply.data, id);
  }
  async function matchingInstance(id: number) {
    const value = await call(id, "terminal.get", { terminal }).catch((error: unknown) => {
      if (
        error instanceof CoreRpcError &&
        typeof error.kind === "string" &&
        ["not_found", "finished", "unavailable", "machine_unknown"].includes(error.kind)
      )
        return;
      throw error;
    });
    if (
      typeof value === "object" &&
      value !== null &&
      "address" in value &&
      value.address === address &&
      "state" in value &&
      value.state === "live" &&
      "created_ms" in value &&
      value.created_ms === route.createdMs &&
      "pid" in value &&
      value.pid === route.pid
    )
      return {
        foreground: terminalForeground("foreground" in value ? value.foreground : undefined),
      };
  }
  try {
    socket.setTimeout(RPC_TIMEOUT_MS, () => socket.destroy());
    if ((await helloFramed(socket, reader)).id !== route.hostCoreId || !(await matchingInstance(2)))
      return;
    socket.setTimeout(0);
    const reply = await call(3, "terminal.put", { terminal, name, data: bytes.toString("base64") });
    if (
      typeof reply !== "object" ||
      reply === null ||
      !("bytes" in reply) ||
      reply.bytes !== bytes.length ||
      !("path" in reply) ||
      typeof reply.path !== "string"
    )
      throw new CoreProtocolError("Invalid core file reply.");
    socket.setTimeout(RPC_TIMEOUT_MS);
    const instance = await matchingInstance(4);
    if (instance) return { path: reply.path, ...instance };
  } finally {
    socket.destroy();
  }
}
