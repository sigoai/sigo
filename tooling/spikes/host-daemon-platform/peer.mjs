import { dlopen, ptr } from "bun:ffi";
import { deepEqual, equal, ok } from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createConnection, createServer } from "node:net";

const [mode, socketPath] = process.argv.slice(2);
if (mode === "client") {
  const socket = createConnection(socketPath);
  await once(socket, "connect");
  socket.write("hello");
  const [data] = await once(socket, "data");
  equal(String(data), "ready");
  socket.end();
} else {
  const mac = process.platform === "darwin";
  const { symbols, close } = dlopen(mac ? "/usr/lib/libSystem.B.dylib" : "libc.so.6", {
    getsockopt: { args: ["i32", "i32", "i32", "ptr", "ptr"], returns: "i32" },
    ...(mac ? { getpeereid: { args: ["i32", "ptr", "ptr"], returns: "i32" } } : {}),
  });
  const directory = mkdtempSync("/tmp/sigo-peer-");
  const path = directory + "/s";
  const server = createServer();
  try {
    server.listen(path);
    await once(server, "listening");
    const connection = once(server, "connection");
    // Use a genuine second process so the kernel PID can be compared to spawn's PID.
    const client = Bun.spawn([process.execPath, "client", path], { stderr: "inherit" });
    const [socket] = await connection;
    try {
      const fd = socket._handle?.fd;
      ok(Number.isInteger(fd) && fd >= 0, "Bun did not expose the accepted socket fd");
      const credentials = new Int32Array(mac ? 1 : 3);
      const size = new Uint32Array([credentials.byteLength]);
      // Darwin SOL_LOCAL/LOCAL_PEERPID returns pid_t. Linux SOL_SOCKET/SO_PEERCRED returns ucred.
      equal(symbols.getsockopt(fd, mac ? 0 : 1, mac ? 2 : 17, ptr(credentials), ptr(size)), 0);
      equal(size[0], credentials.byteLength);
      const uid = new Uint32Array(1);
      if (mac) {
        const gid = new Uint32Array(1);
        equal(symbols.getpeereid(fd, ptr(uid), ptr(gid)), 0);
      } else {
        uid[0] = credentials[1];
      }
      const actual = { pid: credentials[0], uid: uid[0] };
      deepEqual(actual, { pid: client.pid, uid: process.getuid() });
      const [data] = await once(socket, "data");
      equal(String(data), "hello");
      socket.write("ready");
      equal(await client.exited, 0);
      console.log(JSON.stringify({ platform: process.platform, bun: Bun.version, fd, ...actual }));
    } finally {
      socket.destroy();
      if (client.exitCode === null) client.kill();
      await client.exited;
    }
  } finally {
    server.close();
    close();
    rmSync(directory, { recursive: true, force: true });
  }
}
