import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import { WorkbenchAssets } from "../src/workbench-assets.ts";

// Static serving for the desktop workbench protocol (ADR-0011, SIGO-118 B3): returns only regular
// files inside the build output directory, falls back to the SPA shell for page paths, and blocks
// traversal, encoded separators, NULs, and symlinks pointing outside; every response carries security
// headers. Expected values come from temporary files created by the test itself.

const SHELL = "<!doctype html><title>Sigo</title>";
const SCRIPT = "console.log('asset')";
const SECRET = "outside the build output";
// Without a Relay or Account Service, pages and static files (including worker scripts) connect only to their own origin.
const CSP =
  "default-src 'self'; img-src 'self' blob: data:; script-src 'self' 'wasm-unsafe-eval' 'sha256-/Q9kq/ZjEkRGqo/eFts/+G0Cjcj0U4DYOAngV7hIqaE=' 'sha256-GZaDvQqe7HN8xDq72RijckVKlF3u0b+7aKQO+6k/F6w=' 'sha256-r8ZpELWxYY/C9VyWCH0y3fEU40DHx5vtDvGvUSn7S3w='; font-src 'self' data:; media-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; frame-src 'none'; form-action 'self'; connect-src 'self';";

let root: string;
let assets: WorkbenchAssets;

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "sigo-assets-")));
  const dist = join(root, "dist");
  mkdirSync(join(dist, "assets"), { recursive: true });
  writeFileSync(join(dist, "index.html"), SHELL);
  writeFileSync(join(dist, "assets", "app.js"), SCRIPT);
  writeFileSync(join(root, "secret.txt"), SECRET);
  symlinkSync(join(root, "secret.txt"), join(dist, "assets", "leak.txt"));
  symlinkSync(root, join(dist, "up"));
  assets = new WorkbenchAssets(dist);
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function expectSecurityHeaders(response: Response) {
  expect(response.headers.get("content-security-policy")).toBe(CSP);
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  // Cross-origin isolation (ADR-0028): screen SharedArrayBuffer requires the page to be crossOriginIsolated.
  expect(response.headers.get("cross-origin-opener-policy")).toBe("same-origin");
  expect(response.headers.get("cross-origin-embedder-policy")).toBe("require-corp");
}

describe("WorkbenchAssets", () => {
  test("产物里的文件原样返回，类型按扩展名", async () => {
    const response = await assets.serve("/assets/app.js");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(await response.text()).toBe(SCRIPT);
    expectSecurityHeaders(response);
  });

  test.each(["/", "/computers/0a9b8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d/terminals/c1/t7", "/login/"])(
    "没有扩展名的页面路径 %s 回退 SPA 壳",
    async (pathname) => {
      const response = await assets.serve(pathname);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(await response.text()).toBe(SHELL);
      expectSecurityHeaders(response);
    },
  );

  test.each(["/assets/missing.js", "/assets/missing.css", "/favicon.ico"])(
    "带扩展名的缺失文件 %s 返回 404，不拿壳冒充",
    async (pathname) => {
      const response = await assets.serve(pathname);
      expect(response.status).toBe(404);
      expect(await response.text()).toBe("");
      expectSecurityHeaders(response);
    },
  );

  test.each([
    "/..%2fsecret.txt",
    "/assets%2f..%2f..%2fsecret.txt",
    "/..%5csecret.txt",
    "/assets/..%5c..%5csecret.txt",
    "/assets/app.js%00.png",
    "/%2e%2e/secret.txt",
    "/assets/%E0%A4%A",
    "//api/terminals",
    "/assets//app.js",
    "/assets/leak.txt",
    "/up/secret.txt",
  ])("穿越尝试 %s 返回 404，读不到产物外的文件", async (pathname) => {
    const response = await assets.serve(pathname);
    expect(response.status).toBe(404);
    const body = await response.text();
    expect(body).not.toContain(SECRET);
    expect(body).toBe("");
    expectSecurityHeaders(response);
  });

  test("SPA 壳带本机环境和服务标记：本机环境 id 与服务地址经页面给出，不经 Host 接口（ADR-0014）", async () => {
    const marked = new WorkbenchAssets(join(root, "dist"), {
      environmentId: "0a9b8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d",
      service: new URL("https://api.sigo.test"),
    });
    const response = await marked.serve("/login/");
    expect(await response.text()).toBe(
      '<meta name="sigo-local-environment" content="0a9b8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d"><meta name="sigo-local-service" content="https://api.sigo.test"><!doctype html><title>Sigo</title>',
    );
    // Static files are returned verbatim.
    expect(await (await marked.serve("/assets/app.js")).text()).toBe(SCRIPT);
  });

  test("产物目录缺失时返回 500，带安全头", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const missing = new WorkbenchAssets(join(root, "no-such-dist"));
      for (const pathname of ["/", "/assets/app.js"]) {
        const response = await missing.serve(pathname);
        expect(response.status).toBe(500);
        expectSecurityHeaders(response);
      }
    } finally {
      error.mockRestore();
    }
  });
});
