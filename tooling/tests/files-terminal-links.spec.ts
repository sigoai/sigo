import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { captureScreen, cleanUp, coreRpc, layoutRpc, startCore } from "./core-fixture.ts";
import { startLinkedEnvironment } from "./linked-environment.ts";
import { startLocalEnvironment } from "./local-environment.ts";

// End-to-end terminal file links -> FilePeek across ALL three sources (ADR-0038, SIGO-429):
// 1. Local Web workbench: `path:line` jump + highlight, directory switch keeping old relative-path provenance,
//    outside-root peeking, non-existent/directory/vanished target refusal, and FilePeek `fromTerminal` UI.
// 2. Relay (other Computer over E2EE streaming tunnel): resolves and peeks on the remote Computer,
//    hides local-only OS actions, and rejects non-existent targets.
// 3. Remote machine (`hc machine` target): resolves strictly on the remote machine (separate `$HOME`),
//    never opening a same-named file on the local host.

function isolatedEnv(home: string, socket: string): Record<string, string> {
  return {
    HOME: home,
    HC_SOCKET: socket,
    XDG_RUNTIME_DIR: home,
    XDG_CONFIG_HOME: home,
    XDG_STATE_HOME: home,
    XDG_DATA_HOME: home,
    XDG_CACHE_HOME: home,
  };
}

const directoryProbe = String.raw`
import json, os, pathlib, sys, time

commands = pathlib.Path(sys.argv[1])
index = 0
os.write(1, b"ready for commands\r\n")
while True:
    command = commands / str(index)
    if command.exists():
        cwd, content = json.loads(command.read_text())
        os.chdir(cwd)
        os.write(1, content.encode())
        index += 1
    time.sleep(0.02)
`;

function reportCwd(path: string): string {
  return `\x1b]7;${pathToFileURL(path).href}\x07`;
}

function buildNumberedFile(prefix: string, totalLines: number): string {
  return (
    Array.from(
      { length: totalLines },
      (_, idx) => `export const line_${idx + 1} = "${prefix} line ${idx + 1}";`,
    ).join("\n") + "\n"
  );
}

async function launchSpoolProbe(
  socketPath: string,
  commandsDir: string,
  name: string,
  cwd: string,
) {
  const spool = join(commandsDir, name);
  mkdirSync(spool, { recursive: true });
  const { result } = await coreRpc(socketPath, "terminal.run", {
    argv: ["python3", "-u", "-c", directoryProbe, spool],
    cwd,
    name,
    no_parent: true,
    no_notify: true,
  });
  const { address } = z.object({ address: z.string() }).parse(result);
  let index = 0;
  return {
    address,
    output(directory: string, text: string) {
      const next = join(spool, "next");
      writeFileSync(next, JSON.stringify([directory, text]));
      renameSync(next, join(spool, String(index++)));
    },
  };
}

async function terminalGrid(socketPath: string, address: string) {
  const { result } = await coreRpc(socketPath, "terminal.get", { terminal: address });
  const { terminal } = z.object({ terminal: z.unknown().optional() }).parse(result);
  return z.object({ cols: z.number(), rows: z.number() }).parse(terminal ?? result);
}

async function seedSinglePaneLayout(
  socketPath: string,
  folder: string,
  terminalAddress: string,
  tabName: string,
) {
  const { version } = z
    .object({ version: z.number() })
    .parse((await layoutRpc(socketPath, "doc.get")).result);
  const set = await layoutRpc(socketPath, "doc.set", {
    version,
    value: {
      spaces: [
        {
          id: "space-links",
          name: "Terminal Links",
          folder,
          tabs: [
            {
              id: "tab-links",
              name: tabName,
              root: { id: "pane-main", type: "block", content: { terminal: terminalAddress } },
            },
          ],
        },
      ],
    },
  });
  expect(set.error).toBeUndefined();
}

async function cmdClickLine(options: {
  readonly page: Page;
  readonly painted: Awaited<ReturnType<typeof captureScreen>>;
  readonly socketPath: string;
  readonly address: string;
  readonly linePrefix: string;
  readonly expectPointer: boolean;
}) {
  const { page, painted, socketPath, address, linePrefix, expectPointer } = options;
  const viewport = page.locator(`[data-scene-address="${address}"]`);
  const view = viewport.locator("[data-terminal-view]");
  const canvas = view.locator("canvas");

  const findRow = async () =>
    (await painted(canvas)).split("\n").findIndex((line) => line.includes(linePrefix));
  await expect.poll(findRow, { timeout: 15_000 }).toBeGreaterThanOrEqual(0);
  const rowIndex = await findRow();
  const bounds = await canvas.boundingBox();
  if (!bounds) throw new Error("Terminal canvas not visible.");
  const { rows } = await terminalGrid(socketPath, address);
  const x = bounds.x + 14;
  const y = bounds.y + ((rowIndex + 0.5) * bounds.height) / rows;

  await page.keyboard.down("Meta");
  try {
    await page.mouse.move(x, y);
    if (expectPointer) {
      let step = 0;
      await expect
        .poll(
          async () => {
            await page.mouse.move(x + (step++ % 2), y);
            return view.evaluate((el) => getComputedStyle(el).cursor);
          },
          { timeout: 10_000 },
        )
        .toBe("pointer");
    } else {
      await page.waitForTimeout(200);
      await expect(view).not.toHaveCSS("cursor", "pointer");
    }
    await page.mouse.click(x, y);
  } finally {
    await page.keyboard.up("Meta");
  }
}

test.describe("Terminal file links -> FilePeek (SIGO-429, real core)", () => {
  test("local Web workbench: Cmd+click opens FilePeek at path:line, preserves old relative path after cd, peeks outside-root files, and rejects missing/dir/vanished", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    test.skip(!process.env.SIGO_TEST_HC, "Requires real herdr-core (SIGO_TEST_HC)");

    const root = mkdtempSync("/tmp/sigo-tl-local-");
    const repoDir = join(root, "repo");
    const dirA = join(repoDir, "dir-a");
    const dirB = join(repoDir, "dir-b");
    mkdirSync(join(dirA, "sub"), { recursive: true });
    mkdirSync(join(dirB, "sub"), { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: repoDir });
    writeFileSync(join(dirA, "sub", "same.ts"), buildNumberedFile("DIR_A_UNIQUE", 120));
    writeFileSync(join(dirB, "sub", "same.ts"), buildNumberedFile("DIR_B_UNIQUE", 120));

    const outsideDir = join(root, "outside");
    mkdirSync(outsideDir, { recursive: true });
    const outsideFile = join(outsideDir, "printed-outside.ts");
    writeFileSync(outsideFile, buildNumberedFile("OUTSIDE_ONLY", 40));
    const vanishingFile = join(outsideDir, "vanishing.ts");
    writeFileSync(vanishingFile, "export const temporary = true;\n");
    const someDir = join(outsideDir, "folder-not-file");
    mkdirSync(someDir, { recursive: true });

    const commands = join(root, "commands");
    mkdirSync(commands);

    let core: Awaited<ReturnType<typeof startCore>> | undefined;
    let env: Awaited<ReturnType<typeof startLocalEnvironment>> | undefined;
    try {
      core = await startCore(join(root, "core"), "tl-local");
      const probe = await launchSpoolProbe(core.socketPath, commands, "dev-web", dirA);
      await seedSinglePaneLayout(core.socketPath, repoDir, probe.address, "Local Links");
      env = await startLocalEnvironment({ root: join(root, "env"), coreSocket: core.socketPath });

      const painted = await captureScreen(page);
      await env.signIn(page);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(env.href);

      const viewport = page.locator(`[data-scene-address="${probe.address}"]`);
      const canvas = viewport.locator("[data-terminal-view] canvas");
      await expect(canvas).toBeVisible({ timeout: 15_000 });
      await expect.poll(() => painted(canvas)).toContain("ready for commands");

      // Files rail starts closed.
      await expect(page.getByRole("complementary", { name: "Files" })).toHaveCount(0);

      // 1. Print relative path in dirA, fill scrollback, cd to dirB, print same relative path at line 12.
      const filler = Array.from({ length: 70 }, (_, idx) => `filler-${idx}\r\n`).join("");
      probe.output(dirA, `\x1b[2J\x1b[H${reportCwd(dirA)}sub/same.ts:85\r\n${filler}`);
      await expect.poll(() => painted(canvas)).toContain("filler-69");
      probe.output(dirB, `${reportCwd(dirB)}sub/same.ts:12\r\nnow-in-b`);
      await expect.poll(() => painted(canvas)).toContain("now-in-b");

      // Click newer line (dirB, line 12) -> Peek opens with rail still closed, status strip + target line 12.
      await cmdClickLine({
        page,
        painted,
        socketPath: core.socketPath,
        address: probe.address,
        linePrefix: "sub/same.ts:12",
        expectPointer: true,
      });

      const peek = page.locator('[data-slot="file-peek"]');
      await expect(peek).toBeVisible({ timeout: 10_000 });
      await expect(page.getByRole("complementary", { name: "Files" })).toHaveCount(0);
      await expect(peek.getByRole("heading", { name: "same.ts" })).toBeVisible();
      await expect(peek.locator('[data-slot="file-peek-strip"]')).toContainText(
        "Opened from dev-web",
      );
      await expect(peek.locator('[data-slot="file-peek-strip"]')).toContainText("Line 12");
      await expect(
        peek.locator('.file-peek-code-line[data-line-number="12"][data-target="true"]'),
      ).toContainText("DIR_B_UNIQUE line 12");

      // Close Peek with Esc.
      await page.keyboard.press("Escape");
      await expect(peek).toHaveCount(0);

      // 2. Scroll back to the OLD row from dirA and Cmd+click `sub/same.ts:85` -> MUST open dirA at line 85!
      await viewport.evaluate((el) => {
        el.scrollTop = 0;
      });
      await expect.poll(() => painted(canvas)).toContain("sub/same.ts:85");
      await cmdClickLine({
        page,
        painted,
        socketPath: core.socketPath,
        address: probe.address,
        linePrefix: "sub/same.ts:85",
        expectPointer: true,
      });

      await expect(peek).toBeVisible({ timeout: 10_000 });
      await expect(peek.locator('[data-slot="file-peek-strip"]')).toContainText("Line 85");
      const line85 = peek.locator(
        '.file-peek-code-line[data-line-number="85"][data-target="true"]',
      );
      await expect(line85).toBeVisible();
      await expect(line85).toContainText("DIR_A_UNIQUE line 85");
      const scrollTop = await peek
        .locator('[data-slot="file-peek-code"]')
        .evaluate((el) => el.scrollTop);
      expect(scrollTop).toBeGreaterThan(500);

      await page.keyboard.press("Escape");
      await expect(peek).toHaveCount(0);

      // 3. Outside-root file printed by terminal can still be peeked at its target line.
      probe.output(dirB, `\x1b[2J\x1b[H${outsideFile}:6\r\noutside-ready`);
      await expect.poll(() => painted(canvas)).toContain("outside-ready");
      await cmdClickLine({
        page,
        painted,
        socketPath: core.socketPath,
        address: probe.address,
        linePrefix: "printed-outside.ts:6",
        expectPointer: true,
      });

      await expect(peek).toBeVisible({ timeout: 10_000 });
      await expect(peek.getByRole("heading", { name: "printed-outside.ts" })).toBeVisible();
      await expect(
        peek.locator('.file-peek-code-line[data-line-number="6"][data-target="true"]'),
      ).toContainText("OUTSIDE_ONLY line 6");
      await page.keyboard.press("Escape");
      await expect(peek).toHaveCount(0);

      // 4. Non-existent file and directory MUST NOT show pointer or open Peek.
      const missingPath = join(outsideDir, "does-not-exist.ts");
      probe.output(dirB, `\x1b[2J\x1b[H${missingPath}\r\n${someDir}\r\nnegative-ready`);
      await expect.poll(() => painted(canvas)).toContain("negative-ready");
      await cmdClickLine({
        page,
        painted,
        socketPath: core.socketPath,
        address: probe.address,
        linePrefix: "does-not-exist.ts",
        expectPointer: false,
      });
      await expect(peek).toHaveCount(0);

      await cmdClickLine({
        page,
        painted,
        socketPath: core.socketPath,
        address: probe.address,
        linePrefix: "folder-not-file",
        expectPointer: false,
      });
      await expect(peek).toHaveCount(0);

      // 5. File deleted between Cmd+hover and Cmd+click MUST NOT open Peek.
      await viewport.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      probe.output(dirB, `\x1b[2J\x1b[H${vanishingFile}\r\nvanish-ready`);
      await expect.poll(() => painted(canvas)).toContain("vanish-ready");
      const view = viewport.locator("[data-terminal-view]");
      const vanishRow = async () =>
        (await painted(canvas)).split("\n").findIndex((line) => line.includes("vanishing.ts"));
      await expect.poll(vanishRow).toBeGreaterThanOrEqual(0);
      const bounds = await canvas.boundingBox();
      if (!bounds) throw new Error("Expected canvas bounds.");
      const { rows } = await terminalGrid(core.socketPath, probe.address);
      const vx = bounds.x + 14;
      let vy = bounds.y + (((await vanishRow()) + 0.5) * bounds.height) / rows;
      await page.keyboard.down("Meta");
      try {
        let step = 0;
        await expect
          .poll(
            async () => {
              const row = await vanishRow();
              if (row >= 0) {
                vy = bounds.y + ((row + 0.5) * bounds.height) / rows;
              }
              if (step > 0 && step % 3 === 0) {
                await page.mouse.move(bounds.x + bounds.width - 4, bounds.y + bounds.height - 4);
              }
              await page.mouse.move(vx + (step++ % 2), vy);
              return view.evaluate((el) => getComputedStyle(el).cursor);
            },
            { timeout: 10_000 },
          )
          .toBe("pointer");
        rmSync(vanishingFile);
        await page.mouse.click(vx, vy);
      } finally {
        await page.keyboard.up("Meta");
      }
      await page.waitForTimeout(300);
      await expect(peek).toHaveCount(0);
    } finally {
      await cleanUp(
        () => env?.dispose(),
        () => core?.stop(),
        () => rmSync(root, { recursive: true, force: true }),
      );
    }
  });

  test("Relay other Computer: Cmd+click resolves over E2EE Files channel and opens Peek at target line without local OS actions", async ({
    browser,
    page,
  }) => {
    test.setTimeout(90_000);
    test.skip(!process.env.SIGO_TEST_HC, "Requires real herdr-core (SIGO_TEST_HC)");

    const root = mkdtempSync("/tmp/sigo-tl-relay-");
    const repoDir = join(root, "relay-repo");
    mkdirSync(join(repoDir, "src"), { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: repoDir });
    writeFileSync(join(repoDir, "src", "relayed.ts"), buildNumberedFile("RELAY_COMPUTER_DATA", 60));

    const commands = join(root, "commands");
    mkdirSync(commands);

    let core: Awaited<ReturnType<typeof startCore>> | undefined;
    let linked: Awaited<ReturnType<typeof startLinkedEnvironment>> | undefined;
    try {
      core = await startCore(join(root, "core"), "tl-relay");
      const probe = await launchSpoolProbe(core.socketPath, commands, "relay-shell", repoDir);
      await seedSinglePaneLayout(core.socketPath, repoDir, probe.address, "Relay Links");

      linked = await startLinkedEnvironment({
        browser,
        root: join(root, "linked"),
        coreSocket: core.socketPath,
      });

      const painted = await captureScreen(page);
      await linked.signIn(page);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(linked.remoteHref);

      const viewport = page.locator(`[data-scene-address="${probe.address}"]`);
      const canvas = viewport.locator("[data-terminal-view] canvas");
      await expect(canvas).toBeVisible({ timeout: 20_000 });
      await expect.poll(() => painted(canvas), { timeout: 20_000 }).toContain("ready for commands");

      probe.output(repoDir, `\x1b[2J\x1b[H${reportCwd(repoDir)}src/relayed.ts:24\r\nrelay-ready`);
      await expect.poll(() => painted(canvas)).toContain("relay-ready");

      await cmdClickLine({
        page,
        painted,
        socketPath: core.socketPath,
        address: probe.address,
        linePrefix: "src/relayed.ts:24",
        expectPointer: true,
      });

      const peek = page.locator('[data-slot="file-peek"]');
      await expect(peek).toBeVisible({ timeout: 10_000 });
      await expect(peek.getByRole("heading", { name: "relayed.ts" })).toBeVisible();
      await expect(peek.locator('[data-slot="file-peek-strip"]')).toContainText(
        "Opened from relay-shell",
      );
      await expect(peek.locator('[data-slot="file-peek-strip"]')).toContainText("Line 24");
      await expect(
        peek.locator('.file-peek-code-line[data-line-number="24"][data-target="true"]'),
      ).toContainText("RELAY_COMPUTER_DATA line 24");

      // Remote computer via Relay MUST NOT expose local OS actions.
      await peek.getByRole("button", { name: "More actions" }).click();
      await expect(page.getByRole("menuitem", { name: "Open in editor" })).toHaveCount(0);
      await expect(page.getByRole("menuitem", { name: "Reveal in Finder" })).toHaveCount(0);
    } finally {
      await cleanUp(
        () => linked?.dispose(),
        () => core?.stop(),
        () => rmSync(root, { recursive: true, force: true }),
      );
    }
  });

  test("Remote machine (hc machine): Cmd+click resolves strictly on the remote machine and never opens a same-named local file", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const hc = process.env.SIGO_TEST_HC;
    test.skip(!hc, "Requires real herdr-core (SIGO_TEST_HC)");

    const root = mkdtempSync("/tmp/sigo-tl-machine-");
    const localHome = join(root, "local-home");
    const remoteHome = join(root, "remote-home");
    const remoteRepo = join(remoteHome, "remote-repo");
    const commands = join(root, "commands");
    mkdirSync(commands);

    let localCore: Awaited<ReturnType<typeof startCore>> | undefined;
    let remoteCore: Awaited<ReturnType<typeof startCore>> | undefined;
    let env: Awaited<ReturnType<typeof startLocalEnvironment>> | undefined;
    try {
      localCore = await startCore(localHome, "tl-machine-local");
      remoteCore = await startCore(remoteHome, "tl-machine-remote");

      mkdirSync(join(remoteRepo, "src"), { recursive: true });
      execFileSync("git", ["init", "-q"], { cwd: remoteRepo });

      // Place a SAME-NAMED file under BOTH local $HOME and remote $HOME with completely distinct contents,
      // plus a local-only trap file that exists ONLY in local $HOME.
      writeFileSync(
        join(localHome, "shared-target.ts"),
        buildNumberedFile("LOCAL_HOST_TRAP_DO_NOT_OPEN", 30),
      );
      writeFileSync(
        join(remoteHome, "shared-target.ts"),
        buildNumberedFile("REMOTE_MACHINE_TRUTH", 30),
      );
      writeFileSync(join(localHome, "local-only-trap.ts"), "export const trap = 'local';\n");
      writeFileSync(
        join(remoteRepo, "src", "remote-mod.ts"),
        buildNumberedFile("REMOTE_REPO_MODULE", 30),
      );

      const remoteProbe = await launchSpoolProbe(
        remoteCore.socketPath,
        commands,
        "remote-box-term",
        remoteRepo,
      );

      // Link remoteCore as an `hc machine` target on localCore with its own isolated HOME=remoteHome.
      const via = Object.entries(isolatedEnv(remoteHome, remoteCore.socketPath))
        .map(([key, value]) => `${key}=${value}`)
        .join(" ");
      execFileSync(
        hc!,
        [
          "machine",
          "add",
          "--temp",
          "--name",
          "tl-remote-box",
          "--via",
          `/usr/bin/env ${via} /bin/sh -c`,
        ],
        {
          cwd: root,
          env: { ...process.env, ...isolatedEnv(localHome, localCore.socketPath) },
          timeout: 15_000,
        },
      );

      env = await startLocalEnvironment({
        root: join(root, "env"),
        coreSocket: localCore.socketPath,
        env: { HOME: localHome },
      });

      const painted = await captureScreen(page);
      await env.signIn(page);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(env.href);

      // Open the remote machine's terminal directly from the sidebar fallback list.
      const remoteTerminal = page.getByRole("link", { name: "remote-box-term", exact: true });
      await remoteTerminal.click();

      const viewport = page.locator(`[data-scene-address="${remoteProbe.address}"]`);
      const canvas = viewport.locator("[data-terminal-view] canvas");
      await expect(canvas).toBeVisible({ timeout: 20_000 });
      await expect.poll(() => painted(canvas), { timeout: 20_000 }).toContain("ready for commands");

      // 1. `~/shared-target.ts:10` MUST resolve against remoteHome (REMOTE_MACHINE_TRUTH), NEVER localHome!
      remoteProbe.output(remoteRepo, "\x1b[2J\x1b[H~/shared-target.ts:10\r\nremote-home-ready");
      await expect.poll(() => painted(canvas)).toContain("remote-home-ready");

      await cmdClickLine({
        page,
        painted,
        socketPath: remoteCore.socketPath,
        address: remoteProbe.address,
        linePrefix: "~/shared-target.ts:10",
        expectPointer: true,
      });

      const peek = page.locator('[data-slot="file-peek"]');
      await expect(peek).toBeVisible({ timeout: 10_000 });
      await expect(peek.getByRole("heading", { name: "shared-target.ts" })).toBeVisible();
      await expect(peek.locator('[data-slot="file-peek-strip"]')).toContainText("Line 10");
      await expect(
        peek.locator('.file-peek-code-line[data-line-number="10"][data-target="true"]'),
      ).toContainText("REMOTE_MACHINE_TRUTH line 10");
      await expect(peek).not.toContainText("LOCAL_HOST_TRAP_DO_NOT_OPEN");

      await page.keyboard.press("Escape");
      await expect(peek).toHaveCount(0);

      // File Peek replaced Terminal Peek. Reopen the remote source before testing a second link.
      await remoteTerminal.click();
      await expect(canvas).toBeVisible();
      // 2. `~/local-only-trap.ts` exists ONLY in localHome -> MUST NOT resolve or open Peek on remote machine!
      remoteProbe.output(remoteRepo, "\x1b[2J\x1b[H~/local-only-trap.ts\r\ntrap-ready");
      await expect.poll(() => painted(canvas)).toContain("trap-ready");
      await cmdClickLine({
        page,
        painted,
        socketPath: remoteCore.socketPath,
        address: remoteProbe.address,
        linePrefix: "~/local-only-trap.ts",
        expectPointer: false,
      });
      await expect(peek).toHaveCount(0);

      // 3. Relative path inside remote repo opens Peek with remote content.
      remoteProbe.output(
        remoteRepo,
        `\x1b[2J\x1b[H${reportCwd(remoteRepo)}src/remote-mod.ts:7\r\nremote-rel-ready`,
      );
      await expect.poll(() => painted(canvas)).toContain("remote-rel-ready");
      await cmdClickLine({
        page,
        painted,
        socketPath: remoteCore.socketPath,
        address: remoteProbe.address,
        linePrefix: "src/remote-mod.ts:7",
        expectPointer: true,
      });
      await expect(peek).toBeVisible({ timeout: 10_000 });
      await expect(
        peek.locator('.file-peek-code-line[data-line-number="7"][data-target="true"]'),
      ).toContainText("REMOTE_REPO_MODULE line 7");
    } finally {
      await cleanUp(
        () => env?.dispose(),
        () => localCore?.stop(),
        () => remoteCore?.stop(),
        () => rmSync(root, { recursive: true, force: true }),
      );
    }
  });
});
