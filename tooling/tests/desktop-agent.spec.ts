import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { chromium, expect, test } from "@playwright/test";

import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import type { TestService } from "../../apps/server/test/service.ts";
import { signInOnWeb } from "../../apps/server/test/web-sign-in.ts";
import {
  createdPersonalAccessTokenSchema,
  personalAccessTokenSessionSchema,
  generatePersonalAccessToken,
} from "../../contexts/accounts/src/contract.ts";
import { accountEnvironmentsSchema } from "../../contexts/relay/src/contract.ts";
import { startLocalService } from "./account-fixture.ts";
import { launchDesktop, trayLabels } from "./desktop-fixture.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

// Agent mode (SIGO-538): an unpackaged Desktop launched with `--agent` signs in with the personal access token in SIGO_TOKEN
// against the Service in SIGO_SERVICE_ORIGIN (a local Miniflare Service here), links this Computer under the worktree's
// computer name, and prints one READY line with a CDP endpoint agents attach to. Missing or rejected tokens exit non-zero.
// Electron is spawned directly (not through Playwright's launcher) so the test sees stdout and the exit code like an agent does.

const desktop = fileURLToPath(new URL("../../apps/desktop-electron/", import.meta.url));
const COMPUTER = "feat-sigo-538";

let service: TestService | undefined;
let root: string | undefined;
let child: ChildProcess | undefined;

test.afterEach(async () => {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = new Promise((resolve) => child?.once("exit", resolve));
    child.kill("SIGTERM");
    const force = setTimeout(() => child?.kill("SIGKILL"), 5_000);
    await exited;
    clearTimeout(force);
  }
  await service?.dispose();
  if (root) rmSync(root, { recursive: true, force: true });
  child = undefined;
  service = undefined;
  root = undefined;
});

function electronBinary(): string {
  const binary: unknown = createRequire(join(desktop, "package.json"))("electron");
  if (typeof binary !== "string") throw new Error("Unable to locate the Electron executable.");
  return binary;
}

interface AgentRun {
  child: ChildProcess;
  output(): string;
  exit: Promise<number | null>;
}

/** Launch Desktop with `--agent` and isolated HOME/XDG/state dirs under `dir`, capturing stdout and stderr together. */
function launchAgent(dir: string, env: Record<string, string>): AgentRun {
  const started = spawn(
    electronBinary(),
    [
      desktop,
      "--agent",
      `--user-data-dir=${join(dir, "desktop")}`,
      "--use-mock-keychain",
      ...(process.platform === "linux" ? ["--password-store=basic"] : []),
    ],
    {
      env: Object.fromEntries(
        Object.entries({
          HOME: dir,
          PATH: process.env.PATH ?? "",
          DISPLAY: process.env.DISPLAY,
          XAUTHORITY: process.env.XAUTHORITY,
          XDG_RUNTIME_DIR: dir,
          XDG_CONFIG_HOME: dir,
          XDG_STATE_HOME: dir,
          XDG_DATA_HOME: dir,
          XDG_CACHE_HOME: dir,
          SIGO_STATE_DIR: join(dir, "state"),
          SIGO_COMPUTER_NAME: COMPUTER,
          SIGO_HOST_DAEMON_BIN: compiledSigo(),
          ...env,
        }).filter((entry): entry is [string, string] => entry[1] !== undefined),
      ),
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  child = started;
  let output = "";
  started.stdout?.on("data", (chunk: Buffer) => (output += chunk.toString()));
  started.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString()));
  return {
    child: started,
    output: () => output,
    exit: new Promise((resolve) => started.once("exit", (code) => resolve(code))),
  };
}

async function accountWithToken(expiresInDays: number | null = 30) {
  const github = fakeGitHub();
  ({ service } = await startLocalService({
    webOrigin: "http://127.0.0.1:1",
    github,
  }));
  const session = await signInOnWeb(service, github);
  const response = await service.fetch("/api/auth/personal-access-token/create", {
    method: "POST",
    headers: { Authorization: `Bearer ${session}`, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "agent", expiresInDays }),
  });
  expect(response.status).toBe(200);
  const { token } = createdPersonalAccessTokenSchema.parse(await response.json());
  const signedIn = await service.fetch("/api/auth/get-session", {
    headers: { Authorization: `Bearer ${token}` },
  });
  const accountId = personalAccessTokenSessionSchema.parse(await signedIn.json()).user.id;
  return { service, session, token, accountId };
}

test("--agent signs in with SIGO_TOKEN, links this computer, and prints one READY line @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1",
    "Needs a graphical session that can run Electron.",
  );
  test.setTimeout(90_000);
  root = mkdtempSync("/tmp/hbda-");
  const account = await accountWithToken(7);
  const run = launchAgent(root, {
    SIGO_TOKEN: account.token,
    SIGO_SERVICE_ORIGIN: account.service.origin.origin,
  });

  await expect.poll(run.output, { timeout: 45_000 }).toMatch(/^READY .*$/m);
  const lines = run.output().split("\n");
  const ready = lines.filter((line) => line.startsWith("READY "));
  expect(ready).toHaveLength(1);
  const match = /^READY service=(\S+) account=(\S+) cdp=(http:\/\/127\.0\.0\.1:\d+)$/.exec(
    ready[0] ?? "",
  );
  expect(match?.[1]).toBe(account.service.origin.origin);
  // The Account is named by id; the email never reaches stdout.
  expect(match?.[2]).toBe(account.accountId);
  expect(run.output()).not.toContain("ada@example.test");
  // The token expires within 7 days: a WARN line precedes READY.
  expect(run.output()).toMatch(/^WARN SIGO_TOKEN expires in 7 days/m);
  // The token never reaches stdout or stderr, and no encrypted session file is written.
  expect(run.output()).not.toContain(account.token);
  expect(existsSync(join(root, "desktop", "account-session.bin"))).toBe(false);

  // The CDP endpoint serves the workbench window, and the renderer cannot see the token.
  const browser = await chromium.connectOverCDP(match?.[3] ?? "");
  try {
    const pages = browser.contexts().flatMap((context) => context.pages());
    const workbench = pages.find((page) => page.url().startsWith("sigo-local://workbench/"));
    expect(workbench).toBeDefined();
    const html = await workbench!.content();
    expect(html).not.toContain(account.token);

    // The agent session is itself a token, so Settings does not offer Personal access tokens management (it would 403).
    const settingsUrl = new URL(workbench!.url());
    settingsUrl.searchParams.set("settings", "tokens");
    await workbench!.goto(settingsUrl.href);
    const nav = workbench!
      .getByRole("dialog", { name: "Settings", exact: true })
      .getByRole("navigation", { name: "Settings" });
    await expect(nav.getByRole("link", { name: "Account" })).toBeVisible();
    await expect(nav.getByRole("link", { name: "Personal access tokens" })).toHaveCount(0);
  } finally {
    await browser.close();
  }

  // This computer is listed under the Account with the worktree's computer name.
  const listed = await account.service.fetch("/v1/account/environments", {
    headers: { Authorization: `Bearer ${account.session}` },
  });
  const { environments } = accountEnvironmentsSchema.parse(await listed.json());
  expect(environments.map((environment) => environment.name)).toContain(COMPUTER);

  // Still exactly one READY line after a while.
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  expect(
    run
      .output()
      .split("\n")
      .filter((line) => line.startsWith("READY ")),
  ).toHaveLength(1);
});

test("--agent without SIGO_TOKEN exits non-zero with a clear error @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1",
    "Needs a graphical session that can run Electron.",
  );
  test.setTimeout(60_000);
  root = mkdtempSync("/tmp/hbda-");
  const run = launchAgent(root, { SIGO_SERVICE_ORIGIN: "http://127.0.0.1:1" });
  expect(await run.exit).not.toBe(0);
  expect(run.output()).toContain("--agent needs SIGO_TOKEN");
  expect(run.output()).not.toContain("READY ");
});

test("--agent with a token the Service rejects exits non-zero @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1",
    "Needs a graphical session that can run Electron.",
  );
  test.setTimeout(60_000);
  root = mkdtempSync("/tmp/hbda-");
  const account = await accountWithToken();
  const unknown = generatePersonalAccessToken();
  const run = launchAgent(root, {
    SIGO_TOKEN: unknown,
    SIGO_SERVICE_ORIGIN: account.service.origin.origin,
  });
  expect(await run.exit).not.toBe(0);
  expect(run.output()).toContain("rejected SIGO_TOKEN");
  expect(run.output()).not.toContain(unknown);
  expect(run.output()).not.toContain("READY ");
});

test("without --agent, SIGO_TOKEN is ignored and Desktop stays signed out @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1",
    "Needs a graphical session that can run Electron.",
  );
  test.setTimeout(60_000);
  root = mkdtempSync("/tmp/hbda-");
  const account = await accountWithToken();
  const app = await launchDesktop(root, account.service.origin, {
    env: { SIGO_TOKEN: account.token },
  });
  try {
    await expect
      .poll(() => trayLabels(app), { timeout: 15_000 })
      .toEqual(["Signed out", "Open Sigo", "---", "Quit Sigo"]);
  } finally {
    await app.close();
  }
});
