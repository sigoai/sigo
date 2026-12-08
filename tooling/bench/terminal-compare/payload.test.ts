import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  DEFAULT_CJK_SGR_BYTES,
  END_MARKER_RGB,
  endMarkerSequence,
  writeSgrCjkPayload,
} from "./payload.ts";

describe("payload", () => {
  it("默认目标体积为 50 MiB，结束标记使用固定的高对比度 truecolor 色块", () => {
    expect(DEFAULT_CJK_SGR_BYTES).toBe(50 * 1024 * 1024);
    expect(END_MARKER_RGB).toEqual({ r: 0, g: 255, b: 128 });
    const marker = endMarkerSequence(4, 60);
    expect(marker).toContain("\x1b[48;2;0;255;128m");
    expect(marker).toContain("\x1b[0m");
    expect(marker.split("\n").length - 1).toBe(4);
  });

  it("确定性生成包含 SGR 颜色与中日韩字符的载荷文件，体积达到目标且不触发结束色标", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sigo-payload-"));
    try {
      const targetBytes = 64 * 1024;
      const fileA = join(dir, "a.txt");
      const fileB = join(dir, "b.txt");
      const metaA = await writeSgrCjkPayload(fileA, targetBytes);
      const metaB = await writeSgrCjkPayload(fileB, targetBytes);
      expect(metaB.bytes).toBe(metaA.bytes);

      const info = await stat(fileA);
      expect(info.size).toBe(metaA.bytes);
      expect(metaA.bytes).toBeGreaterThanOrEqual(targetBytes);
      expect(metaA.bytes).toBeLessThan(targetBytes + 4096);
      expect(metaA.lines).toBeGreaterThan(100);

      const contentA = await readFile(fileA, "utf8");
      const contentB = await readFile(fileB, "utf8");
      expect(contentA).toBe(contentB);
      // Covers ANSI SGR escapes (foreground/background/reset) as well as Chinese, Japanese, and Korean characters.
      expect(contentA).toContain("\x1b[38;2;");
      expect(contentA).toContain("\x1b[0m");
      expect(contentA).toMatch(/[\u4e00-\u9fff]/);
      expect(contentA).toMatch(/[\u3040-\u30ff]/);
      expect(contentA).toMatch(/[\uac00-\ud7af]/);
      // Payload body must never contain the end marker's signature background color to avoid false triggers.
      expect(contentA).not.toContain("48;2;0;255;128");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
