import { expect, test } from "vitest";

import { validTerminalImage } from "../src/terminal-image-format.ts";

// Valid samples are real 1x1 images (PNG matches tooling/tests/clipboard-image-fixture.ts; JPEG was converted from that PNG via macOS sips;
// GIF and WebP are standard minimal valid files). Corrupt samples have fields manually altered per format specs.
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMQrXj9HwAElgJ4oi6TDwAAAABJRU5ErkJggg==",
  "base64",
);
const gif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
const webp = Buffer.from("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==", "base64");
const jpeg = Buffer.from(
  "/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAAAaADAAQAAAABAAAAAQAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/8AAEQgAAQABAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/bAEMAGxsbGxsbLxsbL0IvLy9CWUJCQkJZcFlZWVlZcIhwcHBwcHCIiIiIiIiIiKOjo6Ojo76+vr6+1dXV1dXV1dXV1f/bAEMBISMjNjI2XTIyXd+XfJff39/f39/f39/f39/f39/f39/f39/f39/f39/f39/f39/f39/f39/f39/f39/f39/f3//dAAQAAf/aAAwDAQACEQMRAD8Agooor0jhP//Z",
  "base64",
);

test("四种格式的合法样本通过，类型不符的不通过", () => {
  expect(validTerminalImage(png, "image/png")).toBe(true);
  expect(validTerminalImage(gif, "image/gif")).toBe(true);
  expect(validTerminalImage(webp, "image/webp")).toBe(true);
  expect(validTerminalImage(jpeg, "image/jpeg")).toBe(true);
  expect(validTerminalImage(png, "image/jpeg")).toBe(false);
  expect(validTerminalImage(jpeg, "image/png")).toBe(false);
});

test("PNG：宽高为零、没有 IDAT 的 45 字节文件不通过（旧的首尾签名检查会放过它）", () => {
  const empty = Buffer.from(
    `89504e470d0a1a0a0000000d49484452${"00".repeat(17)}0000000049454e44ae426082`,
    "hex",
  );
  expect(validTerminalImage(empty, "image/png")).toBe(false);
});

test("PNG：截断、CRC 错、IEND 之后还有字节都不通过", () => {
  expect(validTerminalImage(png.subarray(0, png.length - 4), "image/png")).toBe(false);
  const corrupt = Buffer.from(png);
  corrupt[40] = (corrupt[40] ?? 0) ^ 0xff;
  expect(validTerminalImage(corrupt, "image/png")).toBe(false);
  expect(validTerminalImage(Buffer.concat([png, Buffer.of(0)]), "image/png")).toBe(false);
});

test("GIF 缺结尾、JPEG 缺 EOI、WebP 的 RIFF 长度不符都不通过", () => {
  expect(validTerminalImage(gif.subarray(0, gif.length - 1), "image/gif")).toBe(false);
  expect(validTerminalImage(jpeg.subarray(0, jpeg.length - 2), "image/jpeg")).toBe(false);
  expect(validTerminalImage(Buffer.concat([webp, Buffer.of(0, 0)]), "image/webp")).toBe(false);
});

test("宽高超过 8192 不通过", () => {
  const huge = Buffer.from(gif);
  huge.writeUInt16LE(9000, 6);
  expect(validTerminalImage(huge, "image/gif")).toBe(false);
});
