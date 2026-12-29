import { execFileSync } from "node:child_process";
import { crc32, deflateSync } from "node:zlib";

import { expect, type Locator } from "@playwright/test";

export const samplePng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMQrXj9HwAElgJ4oi6TDwAAAABJRU5ErkJggg==",
  "base64",
);

export function multiChunkPng(repeats = 9500) {
  const text = Buffer.from(`Note\0${"sigo".repeat(repeats)}`);
  const chunk = Buffer.alloc(text.length + 12);
  chunk.writeUInt32BE(text.length);
  chunk.write("tEXt", 4);
  text.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return Buffer.concat([samplePng.subarray(0, -12), chunk, samplePng.subarray(-12)]);
}

export async function pasteImage(input: Locator, buffer: Buffer, type = "image/png") {
  await input.evaluate(
    (element, { bytes, type }) => {
      const clipboardData = new DataTransfer();
      clipboardData.items.add(
        new File([Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))], "截图.png", { type }),
      );
      clipboardData.setData("text/plain", "不应写入的同剪贴板文本");
      element.dispatchEvent(
        new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }),
      );
    },
    { bytes: buffer.toString("base64"), type },
  );
}

export function pastedPath(before: string, after: string) {
  expect(after.startsWith(before)).toBe(true);
  const text = Buffer.from(after.slice(before.length), "hex").toString();
  expect(text.startsWith("\x1b[200~")).toBe(true);
  expect(text.endsWith("\x1b[201~")).toBe(true);
  const argument = text.slice(6, -6);
  expect(argument).not.toMatch(/[\r\n]/u);
  expect(argument).not.toContain("\x1b");
  const path = execFileSync(
    "python3",
    ["-c", "import shlex, sys; [path] = shlex.split(sys.argv[1]); print(path)", argument],
    { encoding: "utf8" },
  ).trimEnd();
  expect(path).toContain("core 终端");
  return path;
}

/** A PNG of one color: every row starts with its filter byte. */
export function solidPng(
  width: number,
  height: number,
  color: readonly [number, number, number] = [200, 40, 40],
): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, Buffer.from(color))]);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
