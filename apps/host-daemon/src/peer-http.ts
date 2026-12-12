// oxlint-disable-next-line typescript/triple-slash-reference -- Include the ambient Bun built-in declaration for source consumers.
/// <reference path="./bun-ffi.d.ts" />

import { fstatSync } from "node:fs";
import type { Server as HttpServer } from "node:http";
import { createServer, type Socket } from "node:net";
import type { Duplex } from "node:stream";

import type { NativeCaller } from "./native-caller.ts";
import { hostProcessReader } from "./process-identity.ts";

type Credentials = { pid: number; uid: number };
type ReadCredentials = (socket: Socket, path: string) => Credentials | undefined;

async function socketCredentials(): Promise<ReadCredentials | undefined> {
  const darwin = process.platform === "darwin";
  if ((!darwin && process.platform !== "linux") || !process.versions.bun) return;
  const { dlopen, ptr } = await import("bun:ffi");
  const { symbols } = dlopen(darwin ? "/usr/lib/libSystem.B.dylib" : "libc.so.6", {
    getsockopt: { args: ["i32", "i32", "i32", "ptr", "ptr"], returns: "i32" },
    getpeername: { args: ["i32", "ptr", "ptr"], returns: "i32" },
    getsockname: { args: ["i32", "ptr", "ptr"], returns: "i32" },
    ...(darwin ? { getpeereid: { args: ["i32", "ptr", "ptr"], returns: "i32" } } : {}),
  });
  return (socket, path) => {
    // Bun 1.4.5 exposes the accepted descriptor on net.Socket before HTTP takes ownership.
    const descriptor: unknown = Reflect.get(socket, "_handle")?.fd;
    if (typeof descriptor !== "number" || !Number.isInteger(descriptor) || descriptor < 0) return;
    const address = new Uint8Array(128);
    const size = new Uint32Array([address.byteLength]);
    if (symbols.getsockname(descriptor, ptr(address), ptr(size)) !== 0) return;
    const bound = new TextDecoder().decode(address.subarray(2, size[0])).split("\0", 1)[0];
    if (bound !== path) return;
    size[0] = address.byteLength;
    if (symbols.getpeername(descriptor, ptr(address), ptr(size)) !== 0) return;
    if ((darwin ? address[1] : address[0]) !== 1 || !fstatSync(descriptor).isSocket()) return;
    const data = new Uint32Array(darwin ? 1 : 3);
    size[0] = data.byteLength;
    if (symbols.getsockopt(descriptor, darwin ? 0 : 1, darwin ? 2 : 17, ptr(data), ptr(size)) !== 0)
      return;
    const [pid, linuxUid] = data;
    if (size[0] !== data.byteLength || !pid || pid > 0x7fff_ffff) return;
    if (!darwin) return linuxUid === undefined ? undefined : { pid, uid: linuxUid };
    const uid = new Uint32Array(1);
    const gid = new Uint32Array(1);
    if (symbols.getpeereid?.(descriptor, ptr(uid), ptr(gid)) !== 0 || uid[0] === undefined) return;
    return { pid, uid: uid[0] };
  };
}

let credentials: Promise<ReadCredentials | undefined> | undefined;

export async function privatePeerHttp(
  http: HttpServer,
  path: string,
): Promise<{
  caller(socket: Duplex): NativeCaller;
  start(): Promise<void>;
  stop(): Promise<void>;
}> {
  credentials ??= socketCredentials().catch(() => undefined);
  const [readCredentials, readProcess] = await Promise.all([credentials, hostProcessReader()]);
  const callers = new WeakMap<Duplex, NativeCaller>();
  const connections = new Set<Socket>();
  const server = createServer((socket) => {
    let peer: Credentials | undefined;
    let started: string | undefined;
    try {
      peer = readCredentials?.(socket, path);
      if (peer && peer.uid !== process.geteuid?.()) {
        socket.destroy();
        return;
      }
      const processInfo = peer && readProcess?.(peer.pid);
      if (processInfo?.uid === peer?.uid) started = processInfo?.started;
    } catch {
      // An unreadable peer stays unknown; callers of guarded actions fail closed.
    }
    if (peer && started) callers.set(socket, Object.freeze({ ...peer, started }));
    connections.add(socket);
    socket.once("close", () => connections.delete(socket));
    http.emit("connection", socket);
  });
  return {
    caller: (socket) => callers.get(socket) ?? null,
    start: () =>
      new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(path, () => {
          server.off("error", reject);
          resolve();
        });
      }),
    stop: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        for (const socket of connections) socket.destroy();
      }),
  };
}
