import { describe, expect, test } from "vitest";

import { sessionStoragePrefix } from "./service-storage.ts";

// Session cookies are stored per Service: switching to a self-hosted Service and back preserves the official sign-in.
// SecureStore keys only allow letters, digits, `.`, `-`, and `_`.
describe("sessionStoragePrefix", () => {
  test("官方服务沿用原来的前缀", () => {
    const official = new URL("https://relay.sigo.test");
    expect(sessionStoragePrefix(official, official)).toBe("sigo");
  });

  test("其他服务按 origin 换前缀，只含 SecureStore 允许的字符", () => {
    const official = new URL("https://relay.sigo.test");
    expect(sessionStoragePrefix(new URL("https://relay.example.com"), official)).toBe(
      "sigo_https_relay.example.com",
    );
    expect(sessionStoragePrefix(new URL("http://127.0.0.1:8788"), undefined)).toBe(
      "sigo_http_127.0.0.1_8788",
    );
  });
});
