import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  CoreProtocolError,
  CoreRpcError,
  CoreRpcSession,
  encodeFrame,
  execSessionProgram,
  FRAME_KIND,
  readSessionFile,
} from "./index.ts";

let root: string;
const servers: Server[] = [];
const activeSockets = new Set<Socket>();

interface FramedRequest {
  id: number;
  method: string;
  params: Record<string, unknown>;
}

interface TestPeer {
  sendReply(id: number, result: unknown): void;
  sendError(id: number, kind: string, message?: string): void;
}

async function startFramedCore(
  onRequest: (req: FramedRequest, peer: TestPeer) => void | Promise<void>,
): Promise<string> {
  const path = join(root, `core-${servers.length + 1}.sock`);
  const server = createServer((socket) => {
    activeSockets.add(socket);
    socket.on("error", () => socket.destroy());
    socket.once("close", () => activeSockets.delete(socket));

    let framed = false;
    let pending: Buffer = Buffer.alloc(0);

    const writeMessage = (payload: object) => {
      if (socket.destroyed) return;
      const json = Buffer.from(JSON.stringify(payload));
      if (framed) {
        socket.write(encodeFrame(0, FRAME_KIND.DATA, json));
      } else {
        socket.write(Buffer.concat([json, Buffer.from("\n")]));
      }
    };

    const peer: TestPeer = {
      sendReply(id, result) {
        writeMessage({ jsonrpc: "2.0", id, result });
      },
      sendError(id, kind, message) {
        writeMessage({
          jsonrpc: "2.0",
          id,
          error: { code: -32000, ...(message && { message }), data: { kind } },
        });
      },
    };

    socket.on("data", (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length > 0) {
        let payload: Buffer;
        if (framed) {
          if (pending.length < 9) return;
          const length = pending.readUInt32LE(5);
          if (pending.length < 9 + length) return;
          payload = pending.subarray(9, 9 + length);
          pending = pending.subarray(9 + length);
        } else {
          const newline = pending.indexOf(10);
          if (newline < 0) return;
          payload = pending.subarray(0, newline);
          pending = pending.subarray(newline + 1);
        }

        const parsed = JSON.parse(payload.toString("utf8")) as FramedRequest;
        if (parsed.method === "hello") {
          writeMessage({
            jsonrpc: "2.0",
            id: parsed.id,
            result: {
              generation: 1,
              framed: true,
              core: { id: "core-host", name: "host" },
            },
          });
          framed = true;
          continue;
        }
        void onRequest(parsed, peer);
      }
    });
  });

  servers.push(server);
  server.listen(path);
  await once(server, "listening");
  return path;
}

beforeEach(() => {
  root = mkdtempSync("/tmp/sigo-hc-file-");
});

afterEach(async () => {
  for (const socket of activeSockets) socket.destroy();
  activeSockets.clear();
  for (const server of servers.splice(0)) {
    server.close();
  }
  rmSync(root, { recursive: true, force: true });
});

describe("readSessionFile", () => {
  test("reads a text file with optional offset, limit, cwd, and on target", async () => {
    const seen: FramedRequest[] = [];
    const socketPath = await startFramedCore((req, peer) => {
      seen.push(req);
      if (req.method === "file.read") {
        peer.sendReply(req.id, {
          text: "line2\nline3\n",
          first: 2,
          last: 3,
          lines: 5,
        });
      }
    });

    const session = await CoreRpcSession.connect(socketPath);
    try {
      const result = await readSessionFile(session, {
        path: "src/app.ts",
        cwd: "/repo",
        offset: 2,
        limit: 2,
        on: "builder",
      });

      expect(result).toEqual({
        text: "line2\nline3\n",
        first: 2,
        last: 3,
        lines: 5,
      });
      expect(seen).toHaveLength(1);
      expect(seen[0]?.method).toBe("file.read");
      expect(seen[0]?.params).toEqual({
        path: "src/app.ts",
        cwd: "/repo",
        offset: 2,
        limit: 2,
        on: "builder",
      });
    } finally {
      session.close();
    }
  });

  test("omits optional fields when not provided and handles empty files (last < first)", async () => {
    const seen: FramedRequest[] = [];
    const socketPath = await startFramedCore((req, peer) => {
      seen.push(req);
      peer.sendReply(req.id, { text: "", first: 1, last: 0, lines: 0 });
    });

    const session = await CoreRpcSession.connect(socketPath);
    try {
      const result = await readSessionFile(session, { path: "/repo/empty.txt" });
      expect(result).toEqual({ text: "", first: 1, last: 0, lines: 0 });
      expect(seen[0]?.params).toEqual({ path: "/repo/empty.txt" });
    } finally {
      session.close();
    }
  });

  test("propagates CoreRpcError kinds (not_found, not_text, unavailable) and rejects malformed replies", async () => {
    let call = 0;
    const socketPath = await startFramedCore((req, peer) => {
      call += 1;
      if (call === 1) {
        peer.sendError(req.id, "not_found", "no file");
      } else if (call === 2) {
        peer.sendError(req.id, "not_text", "not UTF-8 text");
      } else {
        peer.sendReply(req.id, { text: 123, first: 1, last: 1, lines: 1 });
      }
    });

    const session = await CoreRpcSession.connect(socketPath);
    try {
      await expect(
        readSessionFile(session, { path: "/missing", on: "builder" }),
      ).rejects.toMatchObject({ name: "CoreRpcError", kind: "not_found" });

      const notTextErr = await readSessionFile(session, { path: "/img.png", on: "builder" }).catch(
        (err: unknown) => err,
      );
      expect(notTextErr).toBeInstanceOf(CoreRpcError);
      expect((notTextErr as CoreRpcError).kind).toBe("not_text");

      await expect(readSessionFile(session, { path: "/bad-reply" })).rejects.toBeInstanceOf(
        CoreProtocolError,
      );
    } finally {
      session.close();
    }
  });
});

describe("execSessionProgram input forwarding", () => {
  test("base64-encodes optional stdin input on machine.exec", async () => {
    const seen: FramedRequest[] = [];
    const socketPath = await startFramedCore((req, peer) => {
      seen.push(req);
      peer.sendReply(req.id, {
        code: 0,
        timed_out: false,
        truncated: false,
        stdout: Buffer.from("runtime.log\0").toString("base64"),
        stderr: "",
      });
    });

    const session = await CoreRpcSession.connect(socketPath);
    try {
      const result = await execSessionProgram(session, {
        argv: ["git", "check-ignore", "-z", "--stdin"],
        cwd: "/repo",
        on: "builder",
        input: "README.md\0runtime.log\0",
      });
      expect(result.code).toBe(0);
      expect(result.stdout.toString("utf8")).toBe("runtime.log\0");
      expect(seen[0]?.params.input).toBe(
        Buffer.from("README.md\0runtime.log\0", "utf8").toString("base64"),
      );
    } finally {
      session.close();
    }
  });
});
