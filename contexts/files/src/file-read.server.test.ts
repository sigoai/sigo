import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import {
  decodeFilesFrame,
  encodeFilesFrame,
  FILES_CHUNK_BYTES,
  FILES_IMAGE_MAX_BYTES,
  FILES_PREFETCH_WINDOW_BYTES,
  FILES_TEXT_MAX_LINES,
  type DecodedFilesFrame,
  type FilesResponseHeader,
} from "./contract.ts";
import {
  createFilesChannelSession,
  createFilesReader,
  createLocalWorktreeSource,
  FilesServiceError,
} from "./server.ts";

/** Valid 1x1 PNG image bytes. */
const MINIMAL_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489" +
    "0000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex",
);

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function collectBytes(chunks: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of chunks) {
    parts.push(chunk);
    total += chunk.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("file.read classification, limits, and safety", () => {
  test("classifies by magic bytes and NUL bytes rather than file extension alone", async () => {
    const dir = makeTempDir("sigo-files-classify-");
    // Plain text disguised with .png extension -> must be classified as text.
    writeFileSync(join(dir, "fake.png"), "actually plain text\nline 2\n");
    // Real PNG disguised with .txt extension -> must be classified as image/png.
    writeFileSync(join(dir, "real-png.txt"), MINIMAL_PNG);
    // Binary with NUL bytes disguised with .ts extension -> must be classified as binary.
    writeFileSync(join(dir, "sneaky.ts"), Buffer.from([0x61, 0x62, 0x00, 0x63, 0xff, 0x00]));
    // SVG content -> must be classified as image/svg+xml.
    writeFileSync(
      join(dir, "icon.svg"),
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>\n',
    );
    // Empty file -> text with 0 lines.
    writeFileSync(join(dir, "empty.txt"), "");

    const reader = createFilesReader({
      source: createLocalWorktreeSource(),
      resolveTerminal: async () => ({ cwd: dir, isRemoteMachine: false }),
    });
    const root = await reader.openRoot(
      { environmentId: "env-1", coreId: "core-1", terminalId: "t1" },
      new AbortController().signal,
    );

    const fakePng = await reader.readFile(
      root.handle,
      "fake.png",
      {},
      new AbortController().signal,
    );
    expect(fakePng.meta.kind).toBe("text");
    expect(fakePng.meta.lineCount).toBe(2);
    expect(fakePng.meta.totalLineCount).toBe(2);
    expect(fakePng.meta.truncated).toBe(false);
    expect(new TextDecoder().decode(await collectBytes(fakePng.chunks))).toBe(
      "actually plain text\nline 2\n",
    );

    const realPngTxt = await reader.readFile(
      root.handle,
      "real-png.txt",
      {},
      new AbortController().signal,
    );
    expect(realPngTxt.meta.kind).toBe("image");
    expect(realPngTxt.meta.mime).toBe("image/png");
    expect(realPngTxt.meta.lineCount).toBeNull();
    expect(Buffer.from(await collectBytes(realPngTxt.chunks))).toEqual(MINIMAL_PNG);

    const sneakyTs = await reader.readFile(
      root.handle,
      "sneaky.ts",
      {},
      new AbortController().signal,
    );
    expect(sneakyTs.meta.kind).toBe("binary");
    expect(sneakyTs.meta.size).toBe(6);
    expect(sneakyTs.meta.lineCount).toBeNull();
    expect((await collectBytes(sneakyTs.chunks)).byteLength).toBe(0);

    const svg = await reader.readFile(root.handle, "icon.svg", {}, new AbortController().signal);
    expect(svg.meta.kind).toBe("image");
    expect(svg.meta.mime).toBe("image/svg+xml");
    expect(new TextDecoder().decode(await collectBytes(svg.chunks))).toContain("<svg");

    const empty = await reader.readFile(root.handle, "empty.txt", {}, new AbortController().signal);
    expect(empty.meta.kind).toBe("text");
    expect(empty.meta.size).toBe(0);
    expect(empty.meta.lineCount).toBe(0);
    expect(empty.meta.totalLineCount).toBe(0);
    expect((await collectBytes(empty.chunks)).byteLength).toBe(0);
  });

  test("truncates text > 512 KiB to first 2,000 lines with exact totalLineCount", async () => {
    const dir = makeTempDir("sigo-files-oversized-");
    const lines: string[] = [];
    for (let i = 1; i <= 2_600; i += 1) {
      lines.push(`line-${String(i).padStart(4, "0")} ${"a".repeat(220)}`);
    }
    const content = `${lines.join("\n")}\n`;
    writeFileSync(join(dir, "big.log"), content);

    const reader = createFilesReader({
      source: createLocalWorktreeSource(),
      resolveTerminal: async () => ({ cwd: dir, isRemoteMachine: false }),
    });
    const root = await reader.openRoot(
      { environmentId: "env-1", coreId: "core-1", terminalId: "t1" },
      new AbortController().signal,
    );

    const result = await reader.readFile(root.handle, "big.log", {}, new AbortController().signal);
    expect(result.meta.kind).toBe("text");
    expect(result.meta.truncated).toBe(true);
    expect(result.meta.lineCount).toBe(FILES_TEXT_MAX_LINES);
    expect(result.meta.totalLineCount).toBe(2_600);
    expect(result.meta.size).toBe(Buffer.byteLength(content));
    expect(result.partial).toBe(false);

    const received = new TextDecoder().decode(await collectBytes(result.chunks));
    const receivedLines = received.replace(/\n$/, "").split("\n");
    expect(receivedLines).toHaveLength(FILES_TEXT_MAX_LINES);
    expect(receivedLines[0]).toContain("line-0001");
    expect(receivedLines.at(-1)).toContain("line-2000");
  });

  test("treats images exceeding 8 MiB as metadata-only binary with zero content bytes", async () => {
    const dir = makeTempDir("sigo-files-huge-img-");
    const oversizedPng = Buffer.alloc(FILES_IMAGE_MAX_BYTES + 1024, 0);
    MINIMAL_PNG.copy(oversizedPng, 0);
    writeFileSync(join(dir, "huge.png"), oversizedPng);

    const reader = createFilesReader({
      source: createLocalWorktreeSource(),
      resolveTerminal: async () => ({ cwd: dir, isRemoteMachine: false }),
    });
    const root = await reader.openRoot(
      { environmentId: "env-1", coreId: "core-1", terminalId: "t1" },
      new AbortController().signal,
    );

    const result = await reader.readFile(root.handle, "huge.png", {}, new AbortController().signal);
    expect(result.meta.kind).toBe("binary");
    expect(result.meta.mime).toBe("image/png");
    expect(result.meta.size).toBe(oversizedPng.byteLength);
    expect((await collectBytes(result.chunks)).byteLength).toBe(0);
  });

  test("enforces path escape rejection, inside symlinks, and sensitive file prefetch refusal", async () => {
    const dir = makeTempDir("sigo-files-safe-");
    const outside = makeTempDir("sigo-files-outside-");
    writeFileSync(join(outside, "secret.txt"), "outside\n");
    writeFileSync(join(dir, "readme.md"), "inside\n");
    writeFileSync(join(dir, ".env"), "DEMO_TOKEN=placeholder\n");
    mkdirSync(join(dir, "sub"), { recursive: true });
    symlinkSync(join(dir, "readme.md"), join(dir, "inside-link"));
    symlinkSync(join(outside, "secret.txt"), join(dir, "outside-link"));

    const reader = createFilesReader({
      source: createLocalWorktreeSource(),
      resolveTerminal: async () => ({ cwd: dir, isRemoteMachine: false }),
    });
    const root = await reader.openRoot(
      { environmentId: "env-1", coreId: "core-1", terminalId: "t1" },
      new AbortController().signal,
    );

    // Inside symlink opens cleanly.
    const inside = await reader.readFile(
      root.handle,
      "inside-link",
      {},
      new AbortController().signal,
    );
    expect(new TextDecoder().decode(await collectBytes(inside.chunks))).toBe("inside\n");

    // Outside symlink and traversal fail closed.
    await expect(
      reader.readFile(root.handle, "outside-link", {}, new AbortController().signal),
    ).rejects.toMatchObject({ code: "outside_root" });
    await expect(
      reader.readFile(root.handle, "../outside/secret.txt", {}, new AbortController().signal),
    ).rejects.toMatchObject({ code: "invalid_path" });
    await expect(
      reader.readFile(root.handle, "sub", {}, new AbortController().signal),
    ).rejects.toMatchObject({ code: "not_file" });

    // Sensitive file: prefetch is refused, explicit open succeeds with sensitive=true.
    await expect(
      reader.readFile(
        root.handle,
        ".env",
        { purpose: "prefetch", maxBytes: FILES_PREFETCH_WINDOW_BYTES },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "sensitive_prefetch_denied" });

    const openedEnv = await reader.readFile(
      root.handle,
      ".env",
      { purpose: "open" },
      new AbortController().signal,
    );
    expect(openedEnv.meta.sensitive).toBe(true);
    expect(new TextDecoder().decode(await collectBytes(openedEnv.chunks))).toBe(
      "DEMO_TOKEN=placeholder\n",
    );
  });
});

describe("FilesChannelSession file.read streaming", () => {
  test("sends file.read.meta first followed by 64 KiB raw binary chunks and supports cancellation", async () => {
    const dir = makeTempDir("sigo-files-stream-");
    // 150 KiB text file -> 3 chunks (64 KiB + 64 KiB + 22 KiB).
    const payloadText = "0123456789abcdef\n".repeat(9_000);
    writeFileSync(join(dir, "multi.txt"), payloadText);

    const reader = createFilesReader({
      source: createLocalWorktreeSource(),
      resolveTerminal: async () => ({ cwd: dir, isRemoteMachine: false }),
    });

    const frames: DecodedFilesFrame<FilesResponseHeader>[] = [];
    const session = createFilesChannelSession({
      reader,
      transport: {
        send(bytes) {
          frames.push(decodeFilesFrame(bytes, "down"));
          return 0;
        },
        drained: () => Promise.resolve(),
        close() {},
      },
    });
    session.start();

    session.receive(
      encodeFilesFrame({
        id: 1,
        op: "root.open",
        reference: { environmentId: "env-1", coreId: "core-1", terminalId: "t1" },
      }),
    );
    await expect
      .poll(() => frames.find((f) => f.header.id === 1))
      .toMatchObject({ header: { op: "root.open.ok" } });
    const rootFrame = frames.find((f) => f.header.id === 1);
    if (!rootFrame || rootFrame.header.op !== "root.open.ok") throw new Error("Expected root");

    session.receive(
      encodeFilesFrame({
        id: 2,
        op: "file.read",
        root: rootFrame.header.root.handle,
        path: "multi.txt",
        purpose: "open",
      }),
    );

    await expect
      .poll(() =>
        frames.some((f) => f.header.id === 2 && f.header.op === "file.read.chunk" && f.header.done),
      )
      .toBe(true);

    const readFrames = frames.filter((f) => f.header.id === 2);
    const metaFrame = readFrames[0];
    if (!metaFrame || metaFrame.header.op !== "file.read.meta") {
      throw new Error("Expected file.read.meta as first frame");
    }
    expect(metaFrame.header.done).toBe(false);
    expect(metaFrame.header.meta.size).toBe(Buffer.byteLength(payloadText));

    const chunkFrames = readFrames.slice(1);
    expect(chunkFrames.length).toBeGreaterThanOrEqual(3);
    for (const [index, frame] of chunkFrames.entries()) {
      if (frame.header.op !== "file.read.chunk") {
        throw new Error(`Expected file.read.chunk at index ${index}`);
      }
      expect(frame.header.seq).toBe(index);
      expect(frame.header.done).toBe(index === chunkFrames.length - 1);
      expect(frame.payload.byteLength).toBeLessThanOrEqual(FILES_CHUNK_BYTES);
    }

    const combined = Buffer.concat(chunkFrames.map((f) => Buffer.from(f.payload))).toString("utf8");
    expect(combined).toBe(payloadText);
  });

  test("enforces server-side deadline on slow file.read", async () => {
    const dir = makeTempDir("sigo-files-read-timeout-");
    const reader = createFilesReader({
      source: {
        resolveRoot: async () => ({
          rootPath: realpathSync(dir),
          name: "slow",
          kind: "directory",
          branch: null,
          isRemoteMachine: false,
        }),
        listDir: async () => ({ entries: [], truncated: false }),
        readFile: async (_root, _path, { signal }) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => {
              reject(new FilesServiceError("cancelled", "Aborted"));
            });
          }),
      },
      resolveTerminal: async () => ({ cwd: dir, isRemoteMachine: false }),
      fileReadDeadlineMs: 40,
    });
    const root = await reader.openRoot(
      { environmentId: "env-1", coreId: "core-1", terminalId: "t1" },
      new AbortController().signal,
    );

    await expect(
      reader.readFile(root.handle, "slow.txt", {}, new AbortController().signal),
    ).rejects.toMatchObject({ code: "timeout" });
  });
});
