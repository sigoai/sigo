import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { unstable_getMiniflareWorkerOptions } from "wrangler";

// The cache Worker from its Wrangler bundle, with a local R2 bucket and stand-in tokens: `ci-token` and
// `ci-token-2` may write, `local-token` may only read. Requests take the turbo client's shape:
// `?slug=<team>` plus `Authorization: Bearer <token>`.

const ORIGIN = "https://turbo-cache.sigo.sh";
const HASH = "4f0c2b9a1d3e5f67";
const script = fileURLToPath(new URL("../dist/index.js", import.meta.url).href);
const config = fileURLToPath(new URL("../wrangler.jsonc", import.meta.url).href);

let worker: Miniflare;
beforeAll(() => {
  const { workerOptions } = unstable_getMiniflareWorkerOptions(config);
  worker = new Miniflare({
    ...workerOptions,
    modules: [{ type: "ESModule", path: script, contents: readFileSync(script) }],
    r2Buckets: { ARTIFACTS: "sigo-turbo-cache" },
    bindings: { TURBO_WRITE_TOKENS: "ci-token, ci-token-2", TURBO_READ_TOKENS: "local-token" },
  });
});
afterAll(async () => {
  await worker.dispose();
});

async function bucket() {
  return worker.getR2Bucket("ARTIFACTS");
}

type CallInit = {
  method?: string;
  body?: string | Uint8Array | ReadableStream<Uint8Array>;
  duplex?: "half";
  headers?: Record<string, string>;
  token?: string | null;
};

async function call(path: string, { token = "ci-token", headers = {}, ...rest }: CallInit = {}) {
  return worker.dispatchFetch(`${ORIGIN}${path}`, {
    ...rest,
    headers: token === null ? headers : { ...headers, Authorization: `Bearer ${token}` },
  });
}

describe("authentication", () => {
  test("status needs no token and reports enabled", async () => {
    const response = await call("/v8/artifacts/status", { token: null });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "enabled" });
  });

  test("a missing or unknown token is rejected", async () => {
    expect((await call(`/v8/artifacts/${HASH}?slug=sigo`, { token: null })).status).toBe(401);
    expect((await call(`/v8/artifacts/${HASH}?slug=sigo`, { token: "wrong" })).status).toBe(401);
  });

  test("every token in the write list is accepted", async () => {
    const response = await call(`/v8/artifacts/${HASH}?slug=sigo`, {
      method: "HEAD",
      token: "ci-token-2",
    });
    expect(response.status).toBe(404);
  });

  test("a read token can HEAD and GET but not PUT", async () => {
    await (await bucket()).put("sigo/readable0123ab", "x");
    const head = await call("/v8/artifacts/readable0123ab?slug=sigo", {
      method: "HEAD",
      token: "local-token",
    });
    expect(head.status).toBe(200);
    const get = await call("/v8/artifacts/readable0123ab?slug=sigo", { token: "local-token" });
    expect(get.status).toBe(200);
    await get.arrayBuffer();

    const put = await call("/v8/artifacts/readonlyput0123?slug=sigo", {
      method: "PUT",
      body: "x",
      headers: { "Content-Length": "1" },
      token: "local-token",
    });
    expect(put.status).toBe(403);
    expect(await (await bucket()).head("sigo/readonlyput0123")).toBeNull();
  });

  test("another team is forbidden", async () => {
    expect((await call(`/v8/artifacts/${HASH}?slug=other-team`)).status).toBe(403);
  });
});

describe("artifacts", () => {
  test("PUT, HEAD, and GET round-trip bytes and turbo metadata", async () => {
    const bytes = new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0xff, 0x00, 0x7f, 0x80]);
    const put = await call(`/v8/artifacts/${HASH}?slug=sigo`, {
      method: "PUT",
      body: bytes,
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Length": String(bytes.byteLength),
        "x-artifact-duration": "1234",
        "x-artifact-tag": "sig-abc",
      },
    });
    expect(put.status).toBe(200);
    expect(await put.json()).toEqual({ urls: [`sigo/${HASH}`] });

    const head = await call(`/v8/artifacts/${HASH}?slug=sigo`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("x-artifact-duration")).toBe("1234");

    const get = await call(`/v8/artifacts/${HASH}?slug=sigo`);
    expect(get.status).toBe(200);
    expect(get.headers.get("x-artifact-tag")).toBe("sig-abc");
    expect(new Uint8Array(await get.arrayBuffer())).toEqual(bytes);
  });

  test("malformed turbo metadata headers are rejected before anything is stored", async () => {
    for (const headers of [
      { "x-artifact-duration": "12 seconds" },
      { "x-artifact-tag": "t".repeat(1025) },
    ]) {
      const response = await call("/v8/artifacts/badmetadata0123?slug=sigo", {
        method: "PUT",
        body: "x",
        headers: { "Content-Length": "1", ...headers },
      });
      expect(response.status).toBe(400);
      await response.arrayBuffer();
    }
    expect(await (await bucket()).head("sigo/badmetadata0123")).toBeNull();
  });

  test("a missing artifact is 404", async () => {
    const response = await call("/v8/artifacts/0000000000000000?slug=sigo");
    expect(response.status).toBe(404);
    await response.arrayBuffer();
  });

  test("the team is also read from teamId", async () => {
    await (await bucket()).put("sigo/teamid0123abcd", "x");
    const response = await call("/v8/artifacts/teamid0123abcd?teamId=sigo", { method: "HEAD" });
    expect(response.status).toBe(200);
  });

  test("a hash with path characters is rejected before it reaches a key", async () => {
    const response = await call("/v8/artifacts/..%2Fother?slug=sigo");
    expect(response.status).toBe(400);
    await response.arrayBuffer();
  });

  test("usage events are accepted and dropped", async () => {
    const response = await call("/v8/artifacts/events?slug=sigo", { method: "POST", body: "[]" });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("");
  });

  test("status accepts GET only, so nothing is ever written to sigo/status", async () => {
    const response = await call("/v8/artifacts/status?slug=sigo", { method: "PUT", body: "x" });
    expect(response.status).toBe(405);
    await response.arrayBuffer();
    expect(await (await bucket()).head("sigo/status")).toBeNull();
  });
});

describe("rust-bin", () => {
  const TARGET = "x86_64-unknown-linux-musl";
  const SHA = "a".repeat(64);
  const MISSING_SHA = "0".repeat(64);

  test("rejects missing or unknown tokens with 401", async () => {
    expect((await call(`/v1/rust-bin/${TARGET}/${SHA}`, { token: null })).status).toBe(401);
    expect((await call(`/v1/rust-bin/${TARGET}/${SHA}`, { token: "wrong" })).status).toBe(401);
  });

  test("PUT, HEAD, and GET round-trip binary bytes under rust-bin/<target>/<sha256>", async () => {
    const bytes = new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00, 0xde, 0xad]);
    const put = await call(`/v1/rust-bin/${TARGET}/${SHA}`, {
      method: "PUT",
      body: bytes,
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Length": String(bytes.byteLength),
      },
    });
    expect(put.status).toBe(200);
    expect(await put.json()).toEqual({ key: `rust-bin/${TARGET}/${SHA}` });

    const stored = await (await bucket()).head(`rust-bin/${TARGET}/${SHA}`);
    expect(stored?.size).toBe(bytes.byteLength);

    const head = await call(`/v1/rust-bin/${TARGET}/${SHA}`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("Content-Length")).toBe(String(bytes.byteLength));
    expect(head.headers.get("Content-Type")).toBe("application/octet-stream");

    const get = await call(`/v1/rust-bin/${TARGET}/${SHA}`);
    expect(get.status).toBe(200);
    expect(get.headers.get("Content-Length")).toBe(String(bytes.byteLength));
    expect(new Uint8Array(await get.arrayBuffer())).toEqual(bytes);
  });

  test("a read-only token can HEAD and GET but cannot PUT", async () => {
    const sha = "b".repeat(64);
    const payload = new Uint8Array([0xcf, 0xfa, 0xed, 0xfe]);
    await (await bucket()).put(`rust-bin/aarch64-apple-darwin/${sha}`, payload);

    const head = await call(`/v1/rust-bin/aarch64-apple-darwin/${sha}`, {
      method: "HEAD",
      token: "local-token",
    });
    expect(head.status).toBe(200);
    expect(head.headers.get("Content-Length")).toBe(String(payload.byteLength));

    const get = await call(`/v1/rust-bin/aarch64-apple-darwin/${sha}`, { token: "local-token" });
    expect(get.status).toBe(200);
    expect(new Uint8Array(await get.arrayBuffer())).toEqual(payload);

    const writeSha = "c".repeat(64);
    const put = await call(`/v1/rust-bin/aarch64-apple-darwin/${writeSha}`, {
      method: "PUT",
      body: payload,
      headers: { "Content-Length": String(payload.byteLength) },
      token: "local-token",
    });
    expect(put.status).toBe(403);
    expect(await (await bucket()).head(`rust-bin/aarch64-apple-darwin/${writeSha}`)).toBeNull();
  });

  test("returns 404 on HEAD and GET when the binary is absent", async () => {
    const head = await call(`/v1/rust-bin/${TARGET}/${MISSING_SHA}`, { method: "HEAD" });
    expect(head.status).toBe(404);

    const get = await call(`/v1/rust-bin/${TARGET}/${MISSING_SHA}`);
    expect(get.status).toBe(404);
    await get.arrayBuffer();
  });

  test("rejects invalid target or sha256 segments with 400", async () => {
    const invalidPaths = [
      `/v1/rust-bin/UPPERCASE/${SHA}`,
      `/v1/rust-bin/..%2Fescape/${SHA}`,
      `/v1/rust-bin/${"a".repeat(65)}/${SHA}`,
      `/v1/rust-bin/${TARGET}/${"A".repeat(64)}`,
      `/v1/rust-bin/${TARGET}/short`,
      `/v1/rust-bin/${TARGET}/${SHA}/extra`,
      `/v1/rust-bin/${TARGET}`,
    ];
    for (const path of invalidPaths) {
      const response = await call(path, { method: "HEAD" });
      expect({ path, status: response.status }).toEqual({ path, status: 400 });
    }
  });

  test("requires a positive Content-Length on PUT and rejects unsupported methods", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]));
        controller.close();
      },
    });
    const missingLength = await call(`/v1/rust-bin/${TARGET}/${"d".repeat(64)}`, {
      method: "PUT",
      body: stream,
      duplex: "half",
    });
    expect(missingLength.status).toBe(411);
    await missingLength.arrayBuffer();

    const zeroLength = await call(`/v1/rust-bin/${TARGET}/${"d".repeat(64)}`, {
      method: "PUT",
      body: new Uint8Array(),
      headers: { "Content-Length": "0" },
    });
    expect(zeroLength.status).toBe(400);
    await zeroLength.arrayBuffer();

    const post = await call(`/v1/rust-bin/${TARGET}/${SHA}`, { method: "POST" });
    expect(post.status).toBe(405);
    await post.arrayBuffer();
  });
});
