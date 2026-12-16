import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { launchDesktop } from "./desktop-fixture.ts";

test("installed package discovers a local core and delivers terminal input @desktop @package", async () => {
  const executable = process.env.SIGO_TEST_DESKTOP_EXECUTABLE;
  test.skip(!executable, "Requires a packaged desktop executable.");
  const hc = process.env.SIGO_TEST_HC;
  if (!hc) throw new Error("SIGO_TEST_HC is required for package acceptance.");
  const intelUnderRosetta = process.env.SIGO_TEST_MAC_INTEL_ROSETTA === "1";
  test.setTimeout(intelUnderRosetta ? 600_000 : 90_000);

  const root = mkdtempSync(join(process.platform === "win32" ? homedir() : "/tmp", "sg-"));
  const session = `release-${process.pid}`;
  const output = join(root, "input.txt");
  const script = join(root, "probe.cjs");
  const env = {
    ...(process.platform === "win32" && process.env),
    PATH: process.env.PATH,
    HOME: root,
    HC_SOCKET: undefined,
    HC_SESSION: session,
    XDG_RUNTIME_DIR: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
  };
  const run = (...args: string[]) => execFileSync(hc, args, { env, cwd: root, timeout: 15_000 });

  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  let started = false;
  try {
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    writeFileSync(
      script,
      [
        'const { writeFileSync } = require("node:fs");',
        'const { createInterface } = require("node:readline");',
        "const input = createInterface({ input: process.stdin, output: process.stdout });",
        'input.question("Ready: ", (line) => {',
        '  writeFileSync(process.argv[2], line, "utf8");',
        "  input.close();",
        "});",
      ].join("\n"),
    );
    run("server", "start");
    started = true;
    run(
      "run",
      "--bg",
      "--no-parent",
      "--no-notify",
      "--name",
      "release-probe",
      process.execPath,
      script,
      output,
    );
    await expect
      .poll(() => run("read", "release-probe").toString("utf8"), {
        message: "The isolated Core must show the probe prompt before Desktop starts",
        timeout: 15_000,
      })
      .toContain("Ready:");
    app = await launchDesktop(root, undefined, { env });
    if (intelUnderRosetta) {
      const runtime = await app.evaluate(({ app: electronApp }) => ({
        arch: process.arch,
        translated: electronApp.runningUnderARM64Translation,
      }));
      expect(runtime).toEqual({ arch: "x64", translated: true });
    }
    const page = await app.firstWindow({ timeout: intelUnderRosetta ? 35_000 : 15_000 });
    const requests: { category: string; status: number | "failed" }[] = [];
    const category = (url: string) => {
      const path = new URL(url).pathname;
      if (path === "/api/layout" || path.startsWith("/api/layout/")) return "layout";
      if (path === "/api/terminals" || path.startsWith("/api/terminals/")) return "terminals";
      if (path.startsWith("/api/")) return "other-api";
      return undefined;
    };
    page.on("response", (response) => {
      const kind = category(response.url());
      if (kind && requests.length < 200)
        requests.push({ category: kind, status: response.status() });
    });
    page.on("requestfailed", (request) => {
      const kind = category(request.url());
      if (kind && requests.length < 200) requests.push({ category: kind, status: "failed" });
    });
    if (intelUnderRosetta) {
      // The first translated launch can load the shell before its Host daemon is ready.
      await expect
        .poll(
          async () =>
            (
              await page
                .goto("sigo-local://workbench/", { timeout: 20_000, waitUntil: "commit" })
                .catch(() => null)
            )?.status(),
          {
            message: "The translated app serves the workbench after Host daemon startup",
            timeout: 150_000,
            intervals: [2_000, 4_000],
          },
        )
        .toBe(200);
    }
    const rendererMessages: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "warning" || message.type() === "error") {
        rendererMessages.push(message.text());
      }
    });
    expect(new URL(page.url()).protocol).toBe("sigo-local:");
    const terminal = page.getByRole("region", { name: "Terminal screen" });
    try {
      await page.getByRole("link", { name: "release-probe", exact: true }).click({
        timeout: intelUnderRosetta ? 240_000 : 30_000,
      });
      await expect(terminal).toBeVisible({ timeout: intelUnderRosetta ? 90_000 : 20_000 });
    } catch (error) {
      let corePromptVisible = false;
      try {
        corePromptVisible = run("read", "release-probe").toString("utf8").includes("Ready:");
      } catch {
        // Record a failed Core probe without exposing command output in CI artifacts.
      }
      await test.info().attach("connection-diagnostics", {
        body: JSON.stringify({ corePromptVisible, requests }, null, 2),
        contentType: "application/json",
      });
      await test.info().attach("renderer-console", {
        body: rendererMessages.join("\n"),
        contentType: "text/plain",
      });
      if (intelUnderRosetta)
        console.log(
          await page
            .locator("body")
            .ariaSnapshot()
            .catch(() => ""),
        );
      throw error;
    }
    const input = terminal.getByRole("textbox", { name: "Terminal input" });
    await expect(input).toBeAttached({ timeout: intelUnderRosetta ? 90_000 : 20_000 });
    await terminal.click();
    await expect(input).toBeFocused();
    await page.keyboard.type("sigo release probe");
    await page.keyboard.press("Enter");
    await expect
      .poll(
        () => {
          try {
            return readFileSync(output, "utf8");
          } catch {
            return null;
          }
        },
        { timeout: intelUnderRosetta ? 30_000 : 5_000 },
      )
      .toBe("sigo release probe");
  } finally {
    try {
      await app?.close();
    } finally {
      if (started) run("server", "stop");
      rmSync(root, { recursive: true, force: true });
    }
  }
});
