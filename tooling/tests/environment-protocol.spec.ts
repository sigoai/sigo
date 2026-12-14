import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test as base } from "@playwright/test";

import { runHostDaemon, runSigoCapture } from "./host-daemon-fixture.ts";

const helloPath = "/api/protocol/hello";

const test = base.extend<{
  daemon: {
    origin: string;
    url: string;
    pid: number | undefined;
    env: NodeJS.ProcessEnv;
  };
}>({
  daemon: async ({ browserName }, use) => {
    const directory = mkdtempSync(`/tmp/sigo-hello-${browserName}-`);
    const env = {
      PATH: process.env.PATH,
      HOME: directory,
      SIGO_STATE_DIR: join(directory, "state"),
      HC_SOCKET: join(directory, "missing-core.sock"),
    };
    const daemon = runHostDaemon(env, 10_000, true);
    try {
      const origin = await daemon.origin;
      const open = runSigoCapture(env, ["open", "--print", "--json"]);
      expect(open.code).toBe(0);
      const url = new URL(JSON.parse(open.stdout).url).href;
      await use({ origin, url, pid: daemon.pid, env });
    } finally {
      await daemon.stop();
      rmSync(directory, { recursive: true, force: true });
    }
  },
});

test("compiled daemon negotiates with the local workbench and CLI status", async ({
  daemon,
  page,
}) => {
  const status = runSigoCapture(daemon.env, ["status", "--json"]);
  expect(status.code).toBe(0);
  expect(JSON.parse(status.stdout)).toMatchObject({
    type: "status",
    holder: { host: "cli", pid: daemon.pid },
  });

  const paths: string[] = [];
  page.on("request", (request) => {
    const address = new URL(request.url());
    if (address.origin === daemon.origin && address.pathname.startsWith("/api/"))
      paths.push(address.pathname);
  });
  const hello = page.waitForResponse((response) => new URL(response.url()).pathname === helloPath);
  await page.goto(daemon.url);
  expect(await (await hello).json()).toMatchObject({
    daemon: { protocolVersion: [1] },
    result: { kind: "compatible", protocolVersion: 1, features: [] },
  });
  await expect(page.getByRole("region", { name: "herdr-core not found" })).toBeVisible();
  expect(paths).not.toContain("/api/environment/stream");
  expect(paths.slice(0, 2)).toEqual(["/api/local/session", helloPath]);
  expect(paths.filter((path) => path === helloPath)).toHaveLength(1);
});

for (const { peer, response, prompt } of [
  {
    peer: "an older daemon",
    response: { status: 404, json: { error: "not_found" } },
    prompt: "Update the Computer service to connect from this device.",
  },
  {
    peer: "a newer daemon",
    response: {
      status: 200,
      json: {
        daemon: { protocolVersion: [2], appVersion: "2.0.0", features: [] },
        result: { kind: "incompatible", action: "update_client" },
      },
    },
    prompt: "Reload this page to get the latest version of Sigo.",
  },
]) {
  test(`local workbench refuses ${peer} and tells the user which side to update`, async ({
    daemon,
    page,
  }) => {
    await page.route(`**${helloPath}`, (route) => route.fulfill(response));
    const procedures: string[] = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith("/api/") && path !== helloPath && path !== "/api/local/session")
        procedures.push(path);
    });
    await page.goto(daemon.url);
    await expect(page.getByText(prompt)).toBeVisible();
    expect(procedures).toEqual([]);
  });
}
