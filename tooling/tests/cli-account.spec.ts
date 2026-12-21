import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { createdPersonalAccessTokenSchema } from "../../contexts/accounts/src/contract.ts";
import { routeGitHub, startLocalService } from "./account-fixture.ts";
import { compiledSigo, runSigoCapture } from "./host-daemon-fixture.ts";

test.use({ trace: "off", screenshot: "off", video: "off" });
test.setTimeout(60_000);

function startLogin(env: NodeJS.ProcessEnv) {
  const child = spawn(compiledSigo(), ["login", "--no-browser", "--json"], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 30_000,
  });
  let receivedUrl: ((url: URL) => void) | undefined;
  let closed: (() => void) | undefined;
  const signInUrl = new Promise<URL>((resolve, reject) => {
    receivedUrl = resolve;
    closed = () => reject(new Error("CLI exited before printing a sign-in URL."));
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
    const url = /^(http:\/\/127\.0\.0\.1:\d+\/v1\/cli\/sign-in-requests\/browser\?[^\s]+)$/m.exec(
      stderr,
    )?.[1];
    if (url) receivedUrl?.(new URL(url));
  });
  const finished = once(child, "close").then(([code]) => {
    closed?.();
    return { code: Number(code), stdout, stderr };
  });
  return { child, signInUrl, finished };
}

test("compiled CLI completes browser PKCE, isolates account sign-in from the Computer link, and clears its stored credential", async ({
  page,
}) => {
  const root = mkdtempSync("/tmp/sigo-cli-account-");
  const github = fakeGitHub();
  const { service } = await startLocalService({ webOrigin: "https://web.example.test", github });
  const { SIGO_TOKEN: _inherited, ...inherited } = process.env;
  const env = { ...inherited, SIGO_STATE_DIR: root, SIGO_SERVICE_ORIGIN: service.origin.origin };
  const login = startLogin(env);
  try {
    const url = await login.signInUrl;
    await routeGitHub(page, github);
    await page.goto(url.href);
    await page.getByRole("link", { name: "Continue with GitHub" }).click();
    const [approval] = await Promise.all([
      page.waitForResponse(
        (response) => new URL(response.url()).pathname === "/v1/cli/sign-in-requests/approve",
      ),
      page.getByRole("button", { name: "Approve CLI sign-in" }).click(),
    ]);
    expect(approval.status()).toBe(303);
    await expect(page.getByText("Return to your terminal to finish signing in.")).toBeVisible();
    expect(new URL(page.url()).pathname).toBe("/v1/cli/sign-in-requests/browser");
    expect(new URL(page.url()).origin).toBe(service.origin.origin);

    const opened = await login.finished;
    expect(opened.code, opened.stdout).toBe(0);
    expect(JSON.parse(opened.stdout)).toMatchObject({
      type: "login",
      account: { name: "Ada Lovelace" },
    });
    const stored = runSigoCapture(env, ["whoami", "--json"]);
    expect(stored.code, stored.stdout).toBe(0);
    expect(JSON.parse(stored.stdout)).toMatchObject({
      type: "whoami",
      account: { name: "Ada Lovelace" },
      source: "stored",
    });

    const credentials = join(root, "cli-credentials");
    if (opened.stderr.includes("Secret Service is unavailable")) {
      expect(process.platform).toBe("linux");
      expect(statSync(root).mode & 0o777).toBe(0o700);
      expect(statSync(credentials).mode & 0o777).toBe(0o700);
      const files = readdirSync(credentials);
      expect(files).toHaveLength(1);
      for (const file of files) expect(statSync(join(credentials, file)).mode & 0o777).toBe(0o600);
    } else {
      expect(existsSync(credentials)).toBe(false);
    }

    const local = runSigoCapture(env, ["status", "--json"]);
    expect(JSON.parse(local.stdout)).toMatchObject({ type: "status", link: "not_linked" });

    const other = await createTestAccount(await service.d1(), { name: "Other test account" });
    const issued = await service.fetch("/api/auth/personal-access-token/create", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${other.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "Transient CLI test", expiresInDays: 30 }),
    });
    expect(issued.status).toBe(200);
    const pat = createdPersonalAccessTokenSchema.parse(await issued.json());
    const automation = { ...env, SIGO_TOKEN: pat.token };
    const overridden = runSigoCapture(automation, ["whoami", "--json"]);
    expect(overridden.code, overridden.stdout).toBe(0);
    expect(JSON.parse(overridden.stdout)).toMatchObject({
      type: "whoami",
      account: { name: "Other test account" },
      source: "environment",
    });
    expect(overridden.output.includes(pat.token)).toBe(false);

    const linked = runSigoCapture(env, ["computer", "link", "--json"]);
    expect(linked.code, linked.stdout).toBe(0);
    const conflict = runSigoCapture(automation, ["whoami", "--json"]);
    expect(conflict.code).toBe(4);
    expect(JSON.parse(conflict.stdout)).toMatchObject({
      type: "error",
      error: { code: "account_mismatch", next: "sigo unlink" },
    });
    expect(conflict.output.includes(pat.token)).toBe(false);

    const logout = runSigoCapture(env, ["logout", "--json"]);
    expect(logout.code, logout.stdout).toBe(0);
    expect(JSON.parse(logout.stdout)).toMatchObject({ type: "logout" });
    expect(runSigoCapture(env, ["whoami", "--json"]).code).toBe(3);
    expect(runSigoCapture(automation, ["login", "--json"]).code).toBe(4);
    if (existsSync(credentials)) expect(readdirSync(credentials)).toEqual([]);
    expect(JSON.parse(runSigoCapture(env, ["status", "--json"]).stdout)).toMatchObject({
      type: "status",
      link: "linked",
    });
  } finally {
    if (login.child.exitCode === null && login.child.signalCode === null) login.child.kill();
    await login.finished;
    runSigoCapture(env, ["logout"]);
    await service.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test("denied browser sign-in leaves the CLI signed out", async ({ page }) => {
  const root = mkdtempSync("/tmp/sigo-cli-denied-");
  const github = fakeGitHub();
  const { service } = await startLocalService({ webOrigin: "", github });
  const { SIGO_TOKEN: _inherited, ...inherited } = process.env;
  const env = { ...inherited, SIGO_STATE_DIR: root, SIGO_SERVICE_ORIGIN: service.origin.origin };
  const login = startLogin(env);
  try {
    await routeGitHub(page, github, false);
    await page.goto((await login.signInUrl).href);
    await page.getByRole("link", { name: "Continue with GitHub" }).click();
    const denied = await login.finished;
    expect(denied.code).toBe(1);
    await expect(page.getByText("Sign-in was denied.", { exact: false })).toBeVisible();
    expect(JSON.parse(denied.stdout)).toMatchObject({
      type: "error",
      error: { code: "failed", next: "sigo login" },
    });
    expect(runSigoCapture(env, ["whoami", "--json"]).code).toBe(3);
  } finally {
    if (login.child.exitCode === null && login.child.signalCode === null) login.child.kill();
    await login.finished;
    runSigoCapture(env, ["logout"]);
    await service.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

for (const scenario of [
  { status: 404, body: null, guidance: "Update the Service" },
  {
    status: 426,
    body: { code: "unsupported_version", version: 2 },
    guidance: "Update the Sigo CLI",
  },
]) {
  test(`compiled CLI reports which side needs updating on HTTP ${scenario.status}`, async () => {
    const paths: string[] = [];
    const server = createServer((request, response) => {
      paths.push(request.url ?? "");
      response.writeHead(scenario.status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(scenario.body));
    });
    const root = mkdtempSync("/tmp/sigo-cli-version-");
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Expected a TCP address");
      const { SIGO_TOKEN: _inherited, ...inherited } = process.env;
      const child = spawn(compiledSigo(), ["login", "--no-browser", "--json"], {
        env: {
          ...inherited,
          SIGO_STATE_DIR: root,
          SIGO_SERVICE_ORIGIN: `http://127.0.0.1:${address.port}`,
        },
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 5_000,
      });
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        stdout += chunk;
      });
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
        stderr += chunk;
      });
      const [code] = await once(child, "close");
      expect(code).toBe(1);
      expect(JSON.parse(stdout)).toMatchObject({
        type: "error",
        error: { next: "sigo login", message: expect.stringContaining(scenario.guidance) },
      });
      expect(stderr).toBe("");
      expect(paths).toEqual(["/v1/cli/sign-in-requests"]);
    } finally {
      server.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
}
