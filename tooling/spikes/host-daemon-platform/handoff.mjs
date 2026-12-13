import { equal, ok } from "node:assert/strict";
import { once } from "node:events";
import { chmodSync, mkdtempSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";

async function request(socket, sequence) {
  const response = once(socket, "data");
  socket.write(String(sequence) + "\n");
  const [data] = await response;
  const [servedBy, echoed] = String(data).trim().split(":");
  equal(echoed, String(sequence));
  ok(servedBy === "old" || servedBy === "new");
  return servedBy;
}

async function newConnection(path, sequence) {
  const socket = createConnection(path);
  try {
    await once(socket, "connect");
    return await request(socket, sequence);
  } finally {
    socket.end();
  }
}

const [mode, generationPath, generation] = process.argv.slice(2);
if (mode === "worker") {
  const server = createServer((socket) => {
    const lines = createInterface({ input: socket });
    lines.on("line", (request) => socket.write(`${generation}:${request}\n`));
  });
  server.listen(generationPath);
  await once(server, "listening");
  chmodSync(generationPath, 0o600);
  console.log("ready");
} else if (mode === "traffic") {
  const results = { old: 0, new: 0 };
  for (let i = 21; i <= 220; i++) {
    results[await newConnection(generationPath, i)]++;
    if (i === 21) console.log("ready");
    await delay(5);
  }
  console.log(JSON.stringify(results));
} else {
  const directory = mkdtempSync("/tmp/sigo-handoff-");
  const path = directory + "/current";
  const workers = [];
  const sockets = new Set();
  const results = { before: 0, during: undefined, after: 0 };

  function spawn(mode, path, name) {
    const child = Bun.spawn([process.execPath, mode, path, ...name], {
      stdout: "pipe",
      stderr: "inherit",
    });
    workers.push(child);
    const lines = createInterface({ input: Readable.fromWeb(child.stdout) });
    return { child, lines: lines[Symbol.asyncIterator]() };
  }

  async function start(name) {
    const { child, lines } = spawn("worker", directory + "/" + name, [name]);
    equal((await lines.next()).value, "ready");
    return child;
  }

  function promote(name) {
    symlinkSync(name, directory + "/next");
    renameSync(directory + "/next", path);
  }

  async function connect() {
    const socket = createConnection(path);
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    await once(socket, "connect");
    return socket;
  }

  try {
    const old = await start("old");
    promote("old");
    const existing = await connect();
    equal(await request(existing, 0), "old");
    for (let i = 1; i <= 20; i++) {
      equal(await newConnection(path, i), "old");
      results.before++;
    }
    const traffic = spawn("traffic", path, []);
    equal((await traffic.lines.next()).value, "ready");
    await start("new");
    promote("new");
    results.during = JSON.parse((await traffic.lines.next()).value);
    equal(await traffic.child.exited, 0);
    equal(results.during.old + results.during.new, 200);
    ok(results.during.old > 0 && results.during.new > 0);
    equal(await request(existing, 221), "old");
    const drained = once(existing, "close");
    existing.end();
    await drained;
    old.kill();
    await old.exited;
    for (let i = 222; i <= 241; i++) {
      equal(await newConnection(path, i), "new");
      results.after++;
    }
    console.log(JSON.stringify({ platform: process.platform, bun: Bun.version, ...results }));
  } finally {
    for (const socket of sockets) socket.destroy();
    for (const worker of workers) {
      if (worker.exitCode === null && worker.signalCode === null) worker.kill();
      await worker.exited;
    }
    rmSync(directory, { recursive: true, force: true });
  }
}
