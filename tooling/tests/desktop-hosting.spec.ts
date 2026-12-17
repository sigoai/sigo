import { spawnSync } from "node:child_process";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { expect, test, type ElectronApplication, type Page } from "@playwright/test";

import { launchDesktop } from "./desktop-fixture.ts";

// Desktop protocol directly serves web build assets (SIGO-120, ADR-0011): deep-link reload gets the SPA shell and boots under CSP,
// unknown paths under `/api/` return 4xx and not HTML, and encoded path traversal cannot read files outside the dist directory.
// Expected values come from independent sources: CSP text copied from the pre-change private listener, and outside-dist file read from real `apps/web/package.json`.

const workbench = "sigo-local://workbench/";
const apiCsp =
  "default-src 'self'; img-src 'self' blob: data:; script-src 'self' 'wasm-unsafe-eval' 'sha256-/Q9kq/ZjEkRGqo/eFts/+G0Cjcj0U4DYOAngV7hIqaE=' 'sha256-GZaDvQqe7HN8xDq72RijckVKlF3u0b+7aKQO+6k/F6w=' 'sha256-r8ZpELWxYY/C9VyWCH0y3fEU40DHx5vtDvGvUSn7S3w='; font-src 'self' data:; media-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; frame-src 'none'; form-action 'self'";
// Page and static assets allow the loopback records channel and the default Account Service's HTTPS and WebSocket endpoints.
// API replies keep the original security headers.
const csp = `${apiCsp}; connect-src 'self' ws://127.0.0.1:* https://api.sigo.sh wss://api.sigo.sh;`;
// File one level above the dist directory (apps/web/dist): traversal would read it if vulnerable.
const outside = readFileSync(
  fileURLToPath(new URL("../../apps/web/package.json", import.meta.url)),
  "utf8",
);

/** TCP ports listened on by this process (one `n<addr>` line per port from lsof); empty array if none. */
function listeningTcp(pid: number) {
  const result = spawnSync(
    "lsof",
    ["-a", "-p", String(pid), "-iTCP", "-sTCP:LISTEN", "-nP", "-Fn"],
    {
      encoding: "utf8",
    },
  );
  if (result.error) throw result.error;
  // lsof exits with 1 and no output when nothing is found; any other non-zero exit is a real error.
  if (result.status !== 0 && (result.status !== 1 || result.stdout.trim()))
    throw new Error(`lsof failed: ${result.stderr}`);
  return result.stdout.split("\n").filter((line) => line.startsWith("n"));
}

let root: string | undefined;
let app: ElectronApplication | undefined;

test.afterEach(async () => {
  await app?.close();
  if (root) rmSync(root, { recursive: true, force: true });
  app = undefined;
  root = undefined;
});

/** Send a protocol request inside the page and return status, content-type, and response body. */
function probe(page: Page, path: string, method = "GET") {
  return page.evaluate(
    async ({ path, method }) => {
      const response = await fetch(path, { method });
      return {
        status: response.status,
        type: response.headers.get("content-type") ?? "",
        etag: response.headers.get("etag"),
        csp: response.headers.get("content-security-policy"),
        nosniff: response.headers.get("x-content-type-options"),
        body: await response.text(),
      };
    },
    { path, method },
  );
}

/**
 * Record CSP script blocks, script load failures, and page errors: new assets (including external `/assets/shell-*.js`) must run under desktop CSP,
 * and prerendered shell must match initial client render (no React #418). CSS data: fonts and inline styles blocked by `default-src 'self'`
 * predate this change (CSP text is unchanged), are unrelated to protocol hosting, and do not count as failures.
 */
function watchLoadFailures(page: Page) {
  const failures: string[] = [];
  page.on("pageerror", (error) => failures.push(error.message));
  page.on("console", (message) => {
    const text = message.text();
    if (message.type() === "error" && /script-src|Refused to (load|execute) .*script/i.test(text))
      failures.push(text);
  });
  page.on("requestfailed", (request) => {
    const reason = request.failure()?.errorText ?? "";
    // Aborted lazy chunks when the test itself navigates away do not count as load failures.
    if (request.resourceType() === "script" && reason !== "net::ERR_ABORTED")
      failures.push(`${request.url()} failed to load: ${reason}`);
  });
  page.on("response", (response) => {
    if (response.request().resourceType() === "script" && response.status() !== 200)
      failures.push(`${response.url()} → ${response.status()}`);
  });
  return failures;
}

test("desktop protocol serves built web assets directly: deep-link reload keeps workbench SPA shell, unknown /api/ paths return 4xx, and traversal cannot escape dist @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1",
    "Requires a graphical session able to run Electron.",
  );
  test.setTimeout(60_000);
  root = mkdtempSync("/tmp/sigo-hosting-");
  app = await launchDesktop(root);
  const page = await app.firstWindow({ timeout: 10_000 });
  const failures = watchLoadFailures(page);

  // Root path: workbench boots (sidebar visible), and response carries the same CSP and nosniff headers as before.
  const home = await page.goto(workbench);
  expect(home?.status()).toBe(200);
  expect(await home?.headerValue("content-security-policy")).toBe(csp);
  expect(await home?.headerValue("x-content-type-options")).toBe("nosniff");
  expect(await home?.headerValue("cross-origin-opener-policy")).toBe("same-origin");
  expect(await home?.headerValue("cross-origin-embedder-policy")).toBe("require-corp");
  await expect(page.getByRole("complementary", { name: "Sidebar" })).toBeVisible({
    timeout: 20_000,
  });

  // Main process listens on no local TCP ports: workbench API is forwarded by the protocol handler to Host daemon's loopback listener in the utility process (ADR-0014).
  // Managed Host daemon runs in a separate utility process, not under the main process pid.
  // Playwright launches Electron with `--inspect=0 --remote-debugging-port=0`: exclude these two harness debug ports from results;
  // read port numbers from Node inspector URL and Chromium's DevToolsActivePort, and fail on any other listening port.
  const main = await app.evaluate(({ app: electronApp }) => {
    const inspector = process.getBuiltinModule("node:inspector").url() ?? "";
    const devtools = process
      .getBuiltinModule("node:fs")
      .readFileSync(`${electronApp.getPath("userData")}/DevToolsActivePort`, "utf8");
    return {
      pid: process.pid,
      harness: [new URL(inspector).port, devtools.split("\n")[0] ?? ""],
    };
  });
  expect(main.harness.every((port) => /^\d+$/.test(port))).toBe(true);
  const listening = listeningTcp(main.pid).filter(
    (line) => !main.harness.some((port) => line.endsWith(`:${port}`)),
  );
  expect(listening).toEqual([]);

  // Static assets are served directly by the protocol handler: JS MIME type is correct, without ETag from the previous sirv listener.
  const script = await page.evaluate(
    () => document.querySelector<HTMLScriptElement>('script[type="module"][src^="/assets/"]')?.src,
  );
  expect(script).toBeTruthy();
  const asset = await probe(page, new URL(script!).pathname);
  expect(asset.status).toBe(200);
  expect(asset.type).toMatch(/^text\/javascript/);
  expect(asset.etag).toBeNull();

  // Deep paths: no matching file in dist, so navigation and reload receive the SPA shell, its scripts run under CSP, and React mounts #root.
  // Use a valid-format environment id (terminal route `/computers/<id>/terminals/<core>/<terminal>`): invalid ids are redirected back to root by guards.
  const deep = `${workbench}computers/00000000-0000-4000-8000-000000000000/terminals/core-a/t1`;
  const shell = await page.goto(deep);
  expect(shell?.status()).toBe(200);
  expect(await shell?.headerValue("content-type")).toMatch(/^text\/html/);
  expect(await shell?.headerValue("content-security-policy")).toBe(csp);
  const reloaded = await page.reload();
  expect(reloaded?.status()).toBe(200);
  expect(page.url()).toBe(deep);
  await expect(page).toHaveTitle("Sigo");
  await expect
    .poll(() => page.evaluate(() => document.querySelector("#root")?.textContent?.trim() ?? ""))
    .not.toBe("");
  // Same shell navigates back to root as the workbench normally: root redirects to this computer's environment workbench `/computers/<local environment id>`.
  await page.goto(workbench);
  await expect(page).toHaveURL(/\/computers\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  await expect(page.getByRole("complementary", { name: "Sidebar" })).toBeVisible({
    timeout: 20_000,
  });
  // Environment workbench deep path: direct open and reload both receive the SPA shell and show this computer's workbench itself (sidebar, Spaces section),
  // keeping the URL unchanged without redirecting back to root.
  const computer = page.url();
  const opened = await page.goto(computer);
  expect(opened?.status()).toBe(200);
  expect(await opened?.headerValue("content-security-policy")).toBe(csp);
  await expect(page.getByRole("complementary", { name: "Sidebar" })).toBeVisible({
    timeout: 20_000,
  });
  const again = await page.reload();
  expect(again?.status()).toBe(200);
  expect(page.url()).toBe(computer);
  await expect(page.getByRole("complementary", { name: "Sidebar" })).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.locator('[data-slot="sidebar-spaces"]')).toBeVisible();
  expect(failures).toEqual([]);

  // `/api/` is a reserved prefix: unknown paths (including invalid computer segments, wrong methods, encoded or uppercase first segments, extra leading slashes, unknown endpoints on another computer)
  // return 4xx with non-HTML body and security headers.
  for (const [path, method] of [
    ["/api/not-a-route", "POST"],
    ["/api/not-a-route", "GET"],
    ["/api", "GET"],
    ["/api/computers/not..valid/terminals", "POST"],
    ["/api/computers/", "POST"],
    ["/api/computers/00000000-0000-4000-8000-000000000000/not-a-route", "POST"],
    ["/%61pi/not-a-route", "GET"],
    ["/%61pi/not-a-route", "POST"],
    ["/%61pi/terminals", "POST"],
    ["/API/not-a-route", "GET"],
    // Extra leading slash (`//api/...`) is still an API path and never returns the SPA shell; written as an absolute URL so it is not treated as protocol-relative host change.
    [`${workbench}/api/terminals`, "GET"],
    [`${workbench}/api/terminals`, "POST"],
    [`${workbench}/api/not-a-route`, "GET"],
  ] as const) {
    const reply = await probe(page, path, method);
    expect(reply.status, `${method} ${path}`).toBeGreaterThanOrEqual(400);
    expect(reply.status, `${method} ${path}`).toBeLessThan(500);
    expect(reply.type, `${method} ${path}`).not.toMatch(/html/);
    expect(reply.body, `${method} ${path}`).not.toMatch(/<html|<!doctype/i);
    expect(reply.csp, `${method} ${path}`).toBe(apiCsp);
    expect(reply.nosniff, `${method} ${path}`).toBe("nosniff");
  }

  // Missing files with extensions do not fall back to the SPA shell: 404, not HTML, security headers present.
  for (const path of [
    "/assets/missing.js",
    "/assets/missing.css",
    "/assets/missing.woff2",
    "/missing.webp",
    "/computers/x/missing.mjs",
  ]) {
    const reply = await probe(page, path);
    expect(reply.status, path).toBe(404);
    expect(reply.type, path).not.toMatch(/html/);
    expect(reply.body, path).toBe("");
    expect(reply.csp, path).toBe(csp);
    expect(reply.nosniff, path).toBe("nosniff");
  }

  // Path traversal: literal and %2e dot segments normalize inside dist; encoded separators are rejected. None can read files outside dist.
  for (const path of [
    "/../package.json",
    "/%2e%2e/package.json",
    "/assets/..%2fpackage.json",
    "/assets/%2e%2e%2fpackage.json",
    "/assets/..%5cpackage.json",
    "/assets/%2e%2e%5c%2e%2e%5capps%5cweb%5cpackage.json",
    "/%2fetc%2fpasswd",
    "/assets/%00",
  ]) {
    const reply = await probe(page, path);
    expect(reply.body, path).not.toBe(outside);
    expect(reply.body, path).not.toContain('"name": "@sigo/web"');
    expect(reply.body, path).not.toContain("root:");
  }
});
