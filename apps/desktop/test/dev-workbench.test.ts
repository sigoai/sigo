import { createServer, type Server } from "node:http";

import { afterAll, beforeAll, expect, test } from "vitest";

import { devContentSecurityPolicy, readDevWorkbench, serveDevPage } from "../src/dev-workbench.ts";
import { WORKBENCH_HEADERS } from "../src/workbench-headers.ts";

// `pnpm dev:desktop` (SIGO-168): dev mode is enabled only via dev runner env vars and ignored in packaged builds;
// production CSP contains no Vite origin, dev CSP allows HMR only for this Vite origin, and page requests forward only to this origin.

const VITE = "http://127.0.0.1:5173";
const DEV_ENV = { SIGO_DEV_WEB_ORIGIN: VITE, SIGO_DEV_USER_DATA: "/tmp/sigo-dev-electron" };

test("没有开发变量或是打包产物时是生产模式：页面仍从构建目录经协议加载", () => {
  expect(readDevWorkbench({}, false)).toBeUndefined();
  expect(readDevWorkbench(DEV_ENV, true)).toBeUndefined();
  expect(readDevWorkbench(DEV_ENV, false)).toEqual({
    webOrigin: VITE,
    userData: "/tmp/sigo-dev-electron",
  });
});

test("开发变量不合格时直接报错，不悄悄退回生产模式", () => {
  for (const webOrigin of [
    "https://127.0.0.1:5173",
    "http://example.com:5173",
    "http://127.0.0.1",
    "http://127.0.0.1:5173/",
    "http://127.0.0.1.evil:5173",
  ])
    expect(() => readDevWorkbench({ ...DEV_ENV, SIGO_DEV_WEB_ORIGIN: webOrigin }, false)).toThrow(
      `SIGO_DEV_WEB_ORIGIN must be a loopback http origin with a port: ${webOrigin}`,
    );
  expect(() => readDevWorkbench({ SIGO_DEV_WEB_ORIGIN: VITE }, false)).toThrow(
    "SIGO_DEV_USER_DATA must be an absolute path.",
  );
  expect(() =>
    readDevWorkbench({ ...DEV_ENV, SIGO_DEV_USER_DATA: "relative/electron" }, false),
  ).toThrow("SIGO_DEV_USER_DATA must be an absolute path.");
});

test("生产 CSP 不含 Vite 来源，也不放开内联脚本与 WebSocket", () => {
  const production = WORKBENCH_HEADERS["Content-Security-Policy"];
  expect(production).toBe(
    "default-src 'self'; img-src 'self' blob: data:; script-src 'self' 'wasm-unsafe-eval' 'sha256-/Q9kq/ZjEkRGqo/eFts/+G0Cjcj0U4DYOAngV7hIqaE=' 'sha256-GZaDvQqe7HN8xDq72RijckVKlF3u0b+7aKQO+6k/F6w=' 'sha256-r8ZpELWxYY/C9VyWCH0y3fEU40DHx5vtDvGvUSn7S3w='; font-src 'self' data:; media-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; frame-src 'none'; form-action 'self'",
  );
  for (const relaxed of ["127.0.0.1", "localhost", "ws:", "unsafe-inline", "connect-src"])
    expect(production).not.toContain(relaxed);
});

test("开发 CSP 只为这一个 Vite 来源放行 HMR WebSocket，另放行数据通道的回环 WebSocket", () => {
  const policy = devContentSecurityPolicy(VITE);
  expect(policy).toContain("connect-src 'self' ws://127.0.0.1:* ws://127.0.0.1:5173;");
  expect(policy).not.toContain("http://127.0.0.1");
  expect(policy).toContain("base-uri 'none'");
  expect(policy).toContain("frame-ancestors 'none'");
  // Same image sources as the packaged policy: pasted-image previews are object URLs.
  expect(policy).toContain("img-src 'self' blob: data:;");
});

let vite: Server;
let origin: string;
const seen: { url: string; accept: string | undefined; cookie: string | undefined }[] = [];

beforeAll(async () => {
  vite = createServer((request, response) => {
    seen.push({
      url: request.url ?? "",
      accept: request.headers.accept,
      cookie: request.headers.cookie,
    });
    response.setHeader("Content-Type", "text/javascript");
    response.setHeader("Set-Cookie", "vite=1");
    response.setHeader("Content-Security-Policy", "default-src *");
    response.end("export default 1;");
  });
  await new Promise<void>((resolve) => vite.listen(0, "127.0.0.1", resolve));
  const address = vite.address();
  if (typeof address !== "object" || !address) throw new Error("no address");
  origin = `http://127.0.0.1:${address.port}`;
});
afterAll(() => {
  vite.close();
});

test("页面请求按协议 URL 的路径与查询串转给 Vite，回复换成开发 CSP、去掉 cookie", async () => {
  const reply = await serveDevPage(
    new Request("sigo-local://workbench/src/client.tsx?t=1", {
      headers: { Accept: "*/*", Cookie: "renderer=1" },
    }),
    origin,
  );
  expect(reply.status).toBe(200);
  expect(await reply.text()).toBe("export default 1;");
  expect(reply.headers.get("content-security-policy")).toBe(devContentSecurityPolicy(origin));
  expect(reply.headers.get("x-content-type-options")).toBe("nosniff");
  expect(reply.headers.get("set-cookie")).toBeNull();
  expect(reply.headers.get("cross-origin-opener-policy")).toBe("same-origin");
  expect(reply.headers.get("cross-origin-embedder-policy")).toBe("require-corp");
  expect(seen.at(-1)).toEqual({ url: "/src/client.tsx?t=1", accept: "*/*", cookie: undefined });
});

test("Vite 连不上时回 502", async () => {
  const closed = createServer();
  await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const address = closed.address();
  if (typeof address !== "object" || !address) throw new Error("no address");
  await new Promise<void>((resolve) => closed.close(() => resolve()));
  const reply = await serveDevPage(
    new Request("sigo-local://workbench/"),
    `http://127.0.0.1:${address.port}`,
  );
  expect(reply.status).toBe(502);
});
