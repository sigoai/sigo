import { expect, it, vi } from "vitest";

import { readBoundedBytes, readBoundedJsonBody, readBoundedText } from "../src/request-body.ts";

function streamedRequest(body: ReadableStream<Uint8Array>): Request {
  // Node requires duplex for streaming uploads. The Worker types omit that field.
  const init = { method: "POST", body, duplex: "half" };
  return new Request("https://service.test", init);
}

it("keeps exact webhook bytes and enforces the limit on actual bytes", async () => {
  const raw = new Uint8Array([0xff, 0x00, 0x80]);
  const request = new Request("https://service.test", { method: "POST", body: raw });
  expect(await readBoundedBytes(request, raw.byteLength)).toEqual(raw);
  const text = new Request("https://service.test", { method: "POST", body: "a\u{1F310}" });
  expect(await readBoundedText(text, 4)).toBeUndefined();
});

it("decodes split UTF-8 for collaboration and rejects malformed document text", async () => {
  const encoded = new TextEncoder().encode(JSON.stringify({ title: "\u{1F310}" }));
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const byte of encoded) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  });
  const request = streamedRequest(stream);
  expect(await readBoundedJsonBody(request, encoded.byteLength)).toEqual({ title: "\u{1F310}" });
  const malformed = new Request("https://service.test", {
    method: "POST",
    body: Uint8Array.of(34, 255, 34),
  });
  expect(await readBoundedJsonBody(malformed, 3)).toBeUndefined();
});

it("rejects an over-limit body even if the peer fails to acknowledge cancellation", async () => {
  const cancel = vi.fn(() => Promise.reject(new Error("Connection closed")));
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array([1, 2]));
      controller.enqueue(new Uint8Array([3]));
    },
    cancel,
  });
  const request = streamedRequest(body);
  await expect(readBoundedText(request, 2)).resolves.toBeUndefined();
  expect(cancel).toHaveBeenCalledOnce();
  expect(body.locked).toBe(false);
});
