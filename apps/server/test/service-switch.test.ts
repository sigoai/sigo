import assert from "node:assert/strict";

import { checkServiceMetadata } from "@sigo/accounts/contract";
import { readServiceAddress } from "@sigo/relay/contract";
import { afterEach, describe, test } from "vitest";

import { startService, type TestService } from "./service.ts";

// Sign-in page "Official / Custom" switch: how user-entered addresses are parsed and how `/.well-known/sigo` determines usability.
// Metadata comes from the real Worker (Miniflare), never hand-crafted responses.

describe("服务地址输入", () => {
  test("容忍省略 https:// 与末尾斜杠，统一成 origin", () => {
    assert.equal(readServiceAddress("relay.example.com")?.href, "https://relay.example.com/");
    assert.equal(
      readServiceAddress("  https://relay.example.com/ ")?.href,
      "https://relay.example.com/",
    );
    assert.equal(
      readServiceAddress("https://relay.example.com:8443")?.href,
      "https://relay.example.com:8443/",
    );
    assert.equal(readServiceAddress("http://127.0.0.1:8788")?.href, "http://127.0.0.1:8788/");
  });

  test("拒绝明文远程地址、带路径或查询的地址和空输入", () => {
    for (const input of [
      "",
      "   ",
      "http://relay.example.com",
      "ftp://relay.example.com",
      "https://relay.example.com/sigo",
      "https://relay.example.com/?a=1",
      "https://user:pass@relay.example.com",
      "not a url",
    ])
      assert.equal(readServiceAddress(input), undefined, input);
  });
});

describe("服务元数据校验", () => {
  let service: TestService | undefined;
  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  async function metadata(target: TestService) {
    const response = await target.fetch("/.well-known/sigo");
    assert.equal(response.status, 200);
    return (await response.json()) as unknown;
  }

  test("元数据公布服务允许登录的 Web origin", async () => {
    service = await startService({ webOrigin: "https://workbench.example.com" });
    const body = await metadata(service);
    assert.deepEqual(body, {
      service: "sigo",
      version: 2,
      providers: ["github", "google"],
      jwks: "https://service.test/api/auth/jwks",
      web: "https://workbench.example.com",
      relay: "https://relay.service.test",
    });
  });

  test("中继回复带 CORP cross-origin：跨源隔离（COEP require-corp）的页面能直接引用（SIGO-295）", async () => {
    service = await startService({ webOrigin: "https://workbench.example.com" });
    for (const path of ["/.well-known/sigo", "/api/auth/jwks", "/no-such-route"]) {
      const response = await service.fetch(path);
      await response.body?.cancel();
      assert.equal(response.headers.get("cross-origin-resource-policy"), "cross-origin", path);
    }
    const relay = await service.relayFetch("/no-such-route");
    assert.equal(relay.status, 404);
    assert.equal(relay.headers.get("cross-origin-resource-policy"), "cross-origin");
  });

  test("地址、JWKS 与 Web origin 都对得上时可用", async () => {
    service = await startService({ webOrigin: "https://workbench.example.com" });
    const result = checkServiceMetadata(
      service.origin,
      await metadata(service),
      "https://workbench.example.com",
    );
    assert.equal(result.ok, true);
    assert.deepEqual(result.ok && result.metadata.providers, ["github", "google"]);
  });

  test("手机没有 Web origin，不检查 web 字段", async () => {
    service = await startService({ webOrigin: "https://workbench.example.com" });
    assert.equal(checkServiceMetadata(service.origin, await metadata(service)).ok, true);
  });

  test("服务没把本网页设为 SIGO_WEB_ORIGIN 时提示 web_not_allowed 并给出它允许的 Web", async () => {
    service = await startService({ webOrigin: "https://workbench.example.com" });
    assert.deepEqual(
      checkServiceMetadata(service.origin, await metadata(service), "https://app.sigo.test"),
      { ok: false, reason: "web_not_allowed", web: "https://workbench.example.com" },
    );
  });

  test("本机工作台页面（回环来源，任意端口）不受 SIGO_WEB_ORIGIN 限制", async () => {
    service = await startService({ webOrigin: "https://workbench.example.com" });
    const body = await metadata(service);
    for (const page of ["http://127.0.0.1:43123", "http://localhost:5173"])
      assert.equal(checkServiceMetadata(service.origin, body, page).ok, true, page);
    assert.equal(checkServiceMetadata(service.origin, body, "http://10.0.0.2:5173").ok, false);
  });

  test("服务声明的 origin（SIGO_SERVICE_ORIGIN）与填的地址不同时提示 origin_mismatch", async () => {
    service = await startService({ origin: "https://relay.example.com" });
    assert.deepEqual(
      checkServiceMetadata(new URL("https://typo.example.com"), await metadata(service)),
      { ok: false, reason: "origin_mismatch", declared: "https://relay.example.com" },
    );
  });

  test("没配任何登录方式时提示 no_providers", async () => {
    service = await startService({
      bindings: {
        GITHUB_CLIENT_ID: "",
        GITHUB_CLIENT_SECRET: "",
        GOOGLE_CLIENT_ID: "",
        GOOGLE_CLIENT_SECRET: "",
      },
    });
    assert.deepEqual(checkServiceMetadata(service.origin, await metadata(service)), {
      ok: false,
      reason: "no_providers",
    });
  });

  test("不是 Sigo 元数据时提示 not_sigo", () => {
    const origin = new URL("https://relay.example.com");
    for (const body of [undefined, "<!doctype html>", { service: "other", version: 1 }])
      assert.deepEqual(checkServiceMetadata(origin, body), { ok: false, reason: "not_sigo" });
  });

  test("服务元数据版本比客户端新时提示 unsupported_version", () => {
    const body = {
      service: "sigo",
      version: 3,
      providers: ["github"],
      jwks: "https://relay.example.com/api/auth/jwks",
      web: "https://workbench.example.com",
      relay: "https://relay.example.com",
    };
    assert.deepEqual(checkServiceMetadata(new URL("https://relay.example.com"), body), {
      ok: false,
      reason: "unsupported_version",
    });
  });
});
