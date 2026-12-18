import { expect, test } from "vitest";

import { livePreviewTarget } from "../src/live-preview.ts";

// A Live Preview window loads only from Host daemon's isolated preview origin or the discovered Relay.

const relay = async () => new URL("https://relay.example.test");
const open = (redeemUrl: unknown) => livePreviewTarget({ title: " Pay page ", redeemUrl }, relay);

test("a local preview stays on the isolated origin Host daemon returned", async () => {
  const preview = await open("http://127.0.0.1:4321/preview/redeem?grant=once");
  expect(preview.title).toBe("Pay page");
  expect(preview.redeemUrl).toBe("http://127.0.0.1:4321/preview/redeem?grant=once");
  expect(preview.allows("http://127.0.0.1:4321/preview/app/session/")).toBe(true);
  expect(preview.allows("http://127.0.0.1:4100/preview/app/session/")).toBe(false);
  expect(preview.allows("http://127.0.0.1:4321/api/terminals")).toBe(false);
  expect(preview.allows("not a url")).toBe(false);
});

test("a remote preview stays below its Environment on the discovered Relay", async () => {
  const base = "https://relay.example.test/v1/environments/env-1/preview";
  const preview = await open(`${base}/redeem?grant=once`);
  expect(preview.allows(`${base}/app/session/`)).toBe(true);
  expect(
    preview.allows("https://relay.example.test/v1/environments/env-2/preview/app/session/"),
  ).toBe(false);
});

test.each([
  "http://127.0.0.1:4321/api/local/session",
  "http://192.168.1.5:4321/preview/redeem?grant=once",
  "https://evil.example.test/v1/environments/env-1/preview/redeem?grant=once",
])("refuses %s", async (redeemUrl) => {
  await expect(open(redeemUrl)).rejects.toThrow("Invalid Live Preview redeem URL.");
});

test.each([undefined, "/preview/redeem?grant=once"])(
  "requires an absolute redeem URL, not %s",
  async (redeemUrl) => {
    await expect(open(redeemUrl)).rejects.toThrow("redeemUrl");
  },
);
