import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { samplePng } from "./clipboard-image-fixture.ts";
import {
  captureScreen,
  cleanUp,
  coreRpc,
  evidenceDir,
  layoutRpc,
  startCore,
} from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";

function isolatedEnv(home: string, socket: string) {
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

const outputProbe = String.raw`
import os, pathlib, sys, time

output = pathlib.Path(sys.argv[1])
directory = pathlib.Path(sys.argv[2])
last = None
while True:
    if output.exists():
        current = output.read_bytes()
        if current != last:
            if directory.exists():
                os.chdir(directory.read_text())
            sys.stdout.buffer.write(b"\x1b[2J\x1b[H" + current)
            sys.stdout.buffer.flush()
            last = current
    time.sleep(0.05)
`;

function reportCwd(path: string) {
  return `\x1b]7;${pathToFileURL(path).href}\x07`;
}

function oscLink(uri: string, text: string) {
  return `\x1b]8;;${uri}\x07${text}\x1b]8;;\x07`;
}

test("Cmd clicking a desktop terminal file opens Peek (and Peek More menu invokes shell.openPath only on local files) @desktop", async () => {
  test.setTimeout(90_000);
  const hc = process.env.SIGO_TEST_HC;
  test.skip(
    process.platform !== "darwin" || process.env.SIGO_TEST_DESKTOP !== "1" || !hc,
    "Requires macOS Electron and an isolated real core.",
  );
  const root = mkdtempSync("/tmp/sigo-fl-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let remoteCore: Awaited<ReturnType<typeof startCore>> | undefined;
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    core = await startCore(join(root, "core"), "file-link-grid");
    const outputFile = join(root, "output");
    const outputDirectory = join(root, "output-directory");
    const target = join(root, "artifact.txt");
    writeFileSync(target, "ARTIFACT_LOCAL_CONTENT\n");
    writeFileSync(outputFile, target);
    const terminal = await coreRpc(core.socketPath, "terminal.run", {
      argv: ["python3", "-u", "-c", outputProbe, outputFile, outputDirectory],
      cwd: root,
      name: "file-link-probe",
      no_parent: true,
      no_notify: true,
    });
    const { address } = z.object({ address: z.string() }).parse(terminal.result);

    const remoteHome = join(root, "machine");
    remoteCore = await startCore(remoteHome, "file-link-remote-grid");
    const remoteOnlyFile = join(remoteHome, "remote-artifact.txt");
    writeFileSync(remoteOnlyFile, "REMOTE_MACHINE_ONLY_CONTENT\n");
    const remoteOutput = join(root, "remote-output");
    writeFileSync(remoteOutput, "~/remote-artifact.txt");
    const remoteTerminal = await coreRpc(remoteCore.socketPath, "terminal.run", {
      argv: ["python3", "-u", "-c", outputProbe, remoteOutput, join(root, "remote-directory")],
      cwd: remoteHome,
      name: "machine-file-link-probe",
      no_parent: true,
      no_notify: true,
    });
    const { address: machineAddress } = z
      .object({ address: z.string() })
      .parse(remoteTerminal.result);
    // File links are exercised in pinned panes so their full cell dimensions stay measurable.
    for (const [socket, terminalAddress] of [
      [core.socketPath, address],
      [remoteCore.socketPath, machineAddress],
    ] as const) {
      const layout = await layoutRpc(socket, "doc.set", {
        version: 0,
        value: {
          spaces: [
            {
              id: "files",
              name: "Files",
              folder: root,
              tabs: [
                {
                  id: "probe",
                  name: "Probe",
                  root: { id: "probe", type: "block", content: { terminal: terminalAddress } },
                },
              ],
            },
          ],
        },
      });
      expect(layout.result).toEqual({ version: 1 });
    }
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
        "file-link-machine",
        "--via",
        `/usr/bin/env ${via} /bin/sh -c`,
      ],
      {
        cwd: root,
        env: { ...process.env, ...isolatedEnv(join(root, "core"), core.socketPath) },
        timeout: 15_000,
      },
    );

    app = await launchDesktop(root, undefined, { env: { HC_SOCKET: core.socketPath } });
    await app.evaluate(({ shell }) => {
      const targets: string[] = [];
      Reflect.set(globalThis, "openedFiles", targets);
      shell.openPath = (targetPath) => {
        targets.push(targetPath);
        return Promise.resolve("");
      };
    });
    const openedFiles = () =>
      app!.evaluate(() => Reflect.get(globalThis, "openedFiles") as string[]);
    const page = await app.firstWindow();
    const painted = await captureScreen(page);
    await page.getByRole("link", { name: "file-link-probe", exact: true }).click();
    const terminalView = (name: string) =>
      page
        .getByRole("region", { name: `${name} terminal`, exact: true })
        .locator("[data-terminal-view]");
    const view = terminalView("file-link-probe");
    const canvas = view.locator("canvas");
    const peek = page.locator('[data-slot="file-peek"]');
    await expect(canvas).toBeVisible();

    async function grid() {
      const { result } = await coreRpc(core!.socketPath, "terminal.get", { terminal: address });
      const { terminal: info } = z.object({ terminal: z.unknown().optional() }).parse(result);
      return z.object({ cols: z.number(), rows: z.number() }).parse(info ?? result);
    }

    async function firstCell(row = 0, surface = canvas) {
      const bounds = await surface.boundingBox();
      if (!bounds) throw new Error("Terminal canvas not visible.");
      if (row === 0) return { x: bounds.x + 4, y: bounds.y + 6 };
      const { rows } = await grid();
      return { x: bounds.x + 4, y: bounds.y + ((row + 0.5) * bounds.height) / rows };
    }

    async function expectPeekAndClose(heading: string, content: string) {
      await expect(peek).toBeVisible({ timeout: 10_000 });
      await expect(peek.getByRole("heading", { name: heading })).toBeVisible();
      await expect(peek.getByRole("region", { name: "File content" })).toContainText(content);
      await page.keyboard.press("Escape");
      await expect(peek).toHaveCount(0);
    }

    await expect.poll(() => painted(canvas)).toContain(target);
    const point = await firstCell();
    await page.mouse.move(point.x, point.y);
    await expect(view).not.toHaveCSS("cursor", "pointer");
    await page.mouse.click(point.x, point.y);
    await expect(view).not.toHaveCSS("cursor", "pointer");
    await expect(peek).toHaveCount(0);

    await page.keyboard.down("Meta");
    await page.mouse.move(point.x + 1, point.y);
    await expect(view).toHaveCSS("cursor", "pointer");
    await expect(peek).toHaveCount(0);
    await page.mouse.click(point.x, point.y);
    await page.keyboard.up("Meta");

    // Cmd+click opens FilePeek (NOT shell.openPath directly).
    await expect(peek).toBeVisible({ timeout: 10_000 });
    await expect(peek.getByRole("heading", { name: "artifact.txt" })).toBeVisible();
    await expect(peek.getByRole("region", { name: "File content" })).toContainText(
      "ARTIFACT_LOCAL_CONTENT",
    );
    expect(await openedFiles()).toEqual([]);

    // Local Desktop "Open in editor" lives in Peek's More menu and invokes shell.openPath.
    await peek.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Open in editor" }).click();
    await expect.poll(openedFiles).toEqual([realpathSync(target)]);
    await expect(page.getByRole("menu")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(peek).toHaveCount(0);
    await expect(view).not.toHaveCSS("cursor", "pointer");

    async function show(bytes: string, label: string) {
      writeFileSync(outputFile, bytes);
      await expect.poll(() => painted(canvas)).toContain(label);
      return firstCell();
    }

    async function cmdClick(position: { x: number; y: number }) {
      await page.keyboard.down("Meta");
      await page.mouse.click(position.x, position.y);
      await page.keyboard.up("Meta");
    }

    // Directories are not peekable.
    const directory = join(root, "artifacts");
    mkdirSync(directory);
    const dirPos = await show("~/artifacts", "~/artifacts");
    await cmdClick(dirPos);
    await page.waitForTimeout(200);
    await expect(peek).toHaveCount(0);

    // Local OSC 8 file://localhost URI opens Peek.
    const uri = pathToFileURL(target);
    const localUri = uri.href.replace("file://", "file://localhost");
    const oscPosition = await show(oscLink(localUri, "Open artifact"), "Open artifact");
    await page.keyboard.down("Meta");
    await page.mouse.move(oscPosition.x + 1, oscPosition.y);
    await expect(view).toHaveCSS("cursor", "pointer");
    await page.mouse.click(oscPosition.x, oscPosition.y);
    await page.keyboard.up("Meta");
    await expectPeekAndClose("artifact.txt", "ARTIFACT_LOCAL_CONTENT");

    // Foreign hostname file:// URI is rejected.
    uri.hostname = "elsewhere.invalid";
    const remote = await show(oscLink(uri.href, "Remote artifact"), "Remote artifact");
    await cmdClick(remote);
    await page.waitForTimeout(200);
    await expect(peek).toHaveCount(0);

    // File deleted between hover and click does not open Peek.
    const vanishing = join(root, "vanishing.txt");
    writeFileSync(vanishing, "EPHEMERAL\n");
    const missing = await show(vanishing, vanishing);
    await page.keyboard.down("Meta");
    await page.mouse.move(missing.x + 1, missing.y);
    await expect(view).toHaveCSS("cursor", "pointer");
    rmSync(vanishing);
    await page.mouse.click(missing.x, missing.y);
    await page.keyboard.up("Meta");
    await page.waitForTimeout(200);
    await expect(peek).toHaveCount(0);

    // Punctuated filename opens exact file (never prefix).
    const duplicate = join(root, "report (copy).txt");
    writeFileSync(join(root, "report"), "PREFIX_WRONG\n");
    writeFileSync(duplicate, "DUPLICATE_EXACT\n");
    const duplicatePosition = await show(duplicate, duplicate);
    await page.keyboard.down("Meta");
    await page.mouse.move(duplicatePosition.x + 24, duplicatePosition.y);
    await expect(view).toHaveCSS("cursor", "pointer");
    await page.mouse.click(duplicatePosition.x + 24, duplicatePosition.y);
    await page.keyboard.up("Meta");
    await expectPeekAndClose("report (copy).txt", "DUPLICATE_EXACT");

    // Relative paths respect OSC 7 output directory.
    const relative = "src/same.txt";
    const first = join(root, "A");
    const second = join(root, "B");
    mkdirSync(join(first, "src"), { recursive: true });
    mkdirSync(join(second, "src"), { recursive: true });
    writeFileSync(join(first, relative), "FROM_DIR_A\n");
    writeFileSync(join(second, relative), "FROM_DIR_B\n");
    writeFileSync(outputDirectory, first);
    await cmdClick(
      await show(
        `\x1b]7;${pathToFileURL(first).href}\x07${relative}\r\nDirectory A`,
        "Directory A",
      ),
    );
    await expectPeekAndClose("same.txt", "FROM_DIR_A");

    writeFileSync(outputDirectory, second);
    await cmdClick(await show(`${reportCwd(second)}${relative}\r\nDirectory B`, "Directory B"));
    await expectPeekAndClose("same.txt", "FROM_DIR_B");

    // Wrapped spaced/CJK path opens from both wrapped rows.
    const { cols } = await grid();
    const firstPart = join(root, "x".repeat(cols - root.length - 1));
    const secondPart = " 设计 notes.txt";
    const wrapped = firstPart + secondPart;
    writeFileSync(wrapped, "WRAPPED_CJK_CONTENT\n");
    await cmdClick(await show(wrapped, secondPart.trim()));
    await expectPeekAndClose(wrapped.split("/").at(-1)!, "WRAPPED_CJK_CONTENT");
    await cmdClick(await firstCell(1));
    await expectPeekAndClose(wrapped.split("/").at(-1)!, "WRAPPED_CJK_CONTENT");

    // Claude Code can print an indented continuation after a path introduced by a fullwidth colon.
    const label = "  设计图：";
    const labelCols = 10;
    const imagePrefix = join(root, "x".repeat(cols - root.length - labelCols - 3));
    const imageSuffix = "preview.png";
    const imagePath = imagePrefix + imageSuffix;
    writeFileSync(imagePath, samplePng);
    const image = peek.getByRole("img", { name: `Preview of ${imagePath.split("/").at(-1)}` });
    await show(`\x1b[?1000h${label}${imagePrefix}\r\n  ${imageSuffix}`, imageSuffix);
    const bounds = await canvas.boundingBox();
    if (!bounds) throw new Error("Terminal canvas not visible.");
    for (const row of [0, 1]) {
      const position = await firstCell(row);
      const col = row === 0 ? labelCols + 1 : 3;
      const x = bounds.x + ((col + 0.5) * bounds.width) / cols;
      await page.keyboard.down("Meta");
      await page.mouse.move(x, position.y);
      await expect(view).toHaveCSS("cursor", "pointer");
      await page.mouse.click(x, position.y);
      await page.keyboard.up("Meta");
      await expect(image).toBeVisible();
      await expect
        .poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth))
        .toBe(1);
      await page.keyboard.press("Escape");
      await expect(peek).toHaveCount(0);
    }

    // An unrelated hard break and a URL query substring do not open Peek.
    await cmdClick(
      await show(`\x1b[?1000l${firstPart}\r\n${secondPart}\r\nhard break`, "hard break"),
    );
    await cmdClick(await firstCell(1));
    await expect(peek).toHaveCount(0);

    const origin = "https://example.test/?";
    const query = `${origin}${"x".repeat(cols - origin.length - 1)}=`;
    await show(query + target, target);
    await cmdClick(await firstCell(1));
    await expect(peek).toHaveCount(0);

    // Web URLs still open externally.
    const web = "https://example.com/file-link-regression";
    await cmdClick(await show(web, web));
    await expect
      .poll(() => app!.evaluate(() => Reflect.get(globalThis, "openedUrls")))
      .toEqual([web]);

    // Remote machine terminal resolves on the remote machine and opens Peek (without local OS actions or shell.openPath).
    await page.getByRole("link", { name: "machine-file-link-probe", exact: true }).click();
    const machine = terminalView("machine-file-link-probe");
    const machineCanvas = machine.locator("canvas");
    await expect.poll(() => painted(machineCanvas)).toContain("~/remote-artifact.txt");
    const machinePos = await firstCell(0, machineCanvas);
    await page.keyboard.down("Meta");
    let offset = 0;
    await expect
      .poll(async () => {
        await page.mouse.move(machinePos.x + (offset++ % 2), machinePos.y);
        return machine.evaluate((element) => getComputedStyle(element).cursor);
      })
      .toBe("pointer");
    await page.mouse.click(machinePos.x, machinePos.y);
    await page.keyboard.up("Meta");
    await expect(peek).toBeVisible({ timeout: 10_000 });
    await expect(peek.getByRole("region", { name: "File content" })).toContainText(
      "REMOTE_MACHINE_ONLY_CONTENT",
    );
    await peek.getByRole("button", { name: "More actions" }).click();
    await expect(page.getByRole("menuitem", { name: "Open in editor" })).toHaveCount(0);
    await expect(page.getByRole("menuitem", { name: "Reveal in Finder" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(peek).toHaveCount(0);

    // No extra shell.openPath calls happened beyond the explicit local "Open in editor" click.
    expect(await openedFiles()).toEqual([realpathSync(target)]);
    writeFileSync(
      join(evidenceDir("SIGO-429"), "desktop-file-open-boundary.json"),
      JSON.stringify({ openedInEditor: await openedFiles(), web }, null, 2),
    );
  } finally {
    await cleanUp(
      () => app?.close(),
      () => core?.stop(),
      () => remoteCore?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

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

test("Cmd clicking an output path on Desktop opens Peek using the directory of those terminal cells @desktop", async () => {
  test.setTimeout(90_000);
  test.skip(
    process.platform !== "darwin" ||
      process.env.SIGO_TEST_DESKTOP !== "1" ||
      !process.env.SIGO_TEST_HC,
    "Requires macOS Electron and an isolated real core.",
  );
  const root = mkdtempSync("/tmp/sigo-cwd-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    core = await startCore(join(root, "core"), "cwd-grid");
    const commands = join(root, "commands");
    mkdirSync(commands);
    const firstDirectory = join(root, "a");
    const secondDirectory = join(root, "b");
    const path = ".scratch/设计 notes.txt";
    mkdirSync(join(firstDirectory, ".scratch"), { recursive: true });
    mkdirSync(join(secondDirectory, ".scratch"), { recursive: true });
    writeFileSync(join(firstDirectory, path), "CELL_DIR_A_CONTENT\n");
    writeFileSync(join(secondDirectory, path), "CELL_DIR_B_CONTENT\n");

    async function launchProbe(name: string, cwd: string) {
      const spool = join(commands, name);
      mkdirSync(spool);
      const { result } = await coreRpc(core!.socketPath, "terminal.run", {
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
    const left = await launchProbe("cwd-probe", firstDirectory);
    const right = await launchProbe("other-cwd-probe", secondDirectory);
    const pane = (id: string, terminal: string) => ({ id, type: "block", content: { terminal } });
    const { version } = z
      .object({ version: z.number() })
      .parse((await layoutRpc(core.socketPath, "doc.get")).result);
    expect(
      (
        await layoutRpc(core.socketPath, "doc.set", {
          version,
          value: {
            spaces: [
              {
                id: "directories",
                name: "Directories",
                folder: root,
                tabs: [
                  {
                    id: "output",
                    name: "Output directories",
                    root: {
                      id: "split",
                      type: "row",
                      children: [pane("left", left.address), pane("right", right.address)],
                    },
                  },
                ],
              },
            ],
          },
        })
      ).error,
    ).toBeUndefined();
    app = await launchDesktop(root, undefined, { env: { HC_SOCKET: core.socketPath } });
    const page = await app.firstWindow();
    const painted = await captureScreen(page);
    await page.getByRole("tab", { name: "Output directories" }).click();
    const viewport = (address: string) => page.locator(`[data-scene-address="${address}"]`);
    const terminalView = (address: string) => viewport(address).locator("[data-terminal-view]");
    const canvasFor = (address: string) => terminalView(address).locator("canvas");
    const peek = page.locator('[data-slot="file-peek"]');
    const canvas = canvasFor(left.address);
    const dimensions = z.object({ cols: z.number(), rows: z.number() });
    async function grid(address: string) {
      const { result } = await coreRpc(core!.socketPath, "terminal.get", { terminal: address });
      const { terminal } = z.object({ terminal: z.unknown().optional() }).parse(result);
      return dimensions.parse(terminal ?? result);
    }

    async function clickOutput(address: string, text: string, allowed = true) {
      const targetCanvas = canvasFor(address);
      const row = async () =>
        (await painted(targetCanvas)).split("\n").findIndex((line) => line.startsWith(text));
      await expect.poll(row).toBeGreaterThanOrEqual(0);
      const bounds = await targetCanvas.boundingBox();
      if (!bounds) throw new Error("Terminal canvas not visible.");
      const { rows } = await grid(address);
      const x = bounds.x + 4;
      const y = bounds.y + (((await row()) + 0.5) * bounds.height) / rows;
      await page.keyboard.down("Meta");
      try {
        await page.mouse.move(x, y);
        if (allowed) {
          let offset = 0;
          await expect
            .poll(async () => {
              await page.mouse.move(x + (offset++ % 2), y);
              return terminalView(address).evaluate((element) => getComputedStyle(element).cursor);
            })
            .toBe("pointer");
        } else {
          await page.waitForTimeout(150);
          await expect(terminalView(address)).not.toHaveCSS("cursor", "pointer");
        }
        await page.mouse.click(x, y);
      } finally {
        await page.keyboard.up("Meta");
      }
    }

    async function expectPeekContentAndClose(expectedText: string) {
      await expect(peek).toBeVisible({ timeout: 10_000 });
      await expect(peek.getByRole("region", { name: "File content" })).toContainText(expectedText);
      await page.keyboard.press("Escape");
      await expect(peek).toHaveCount(0);
    }

    await expect.poll(() => painted(canvas)).toContain("ready for commands");
    const ownsInput = (address: string) =>
      canvasFor(address).evaluate((element) => {
        const hook = Reflect.get(window, "sigoTerminalScreen");
        return Reflect.get(hook, "ownsInput")(element) === true;
      });
    await canvas.click({ position: { x: 4, y: 6 } });
    await expect.poll(() => ownsInput(left.address)).toBe(true);
    left.output(firstDirectory, "\x1b[2J\x1b[H" + reportCwd(firstDirectory) + path);
    await clickOutput(left.address, path);
    await expectPeekContentAndClose("CELL_DIR_A_CONTENT");

    const filler = Array.from({ length: 80 }, (_, row) => `filler ${row}\r\n`).join("");
    left.output(secondDirectory, "\r\n" + filler + reportCwd(secondDirectory) + path);
    await expect.poll(() => painted(canvas)).toContain("filler 79");
    await clickOutput(left.address, path);
    await expectPeekContentAndClose("CELL_DIR_B_CONTENT");

    const scroll = viewport(left.address);
    await scroll.evaluate((element) => {
      element.scrollTop = 0;
    });
    await expect.poll(() => painted(canvas)).toContain("filler 0");
    await clickOutput(left.address, path);
    await expectPeekContentAndClose("CELL_DIR_A_CONTENT");

    const cols = (await grid(left.address)).cols;
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getFocusedWindow();
      if (!win) throw new Error("Workbench window is not focused.");
      const [width = 0, height = 0] = win.getSize();
      win.setSize(width - 120, height);
    });
    await expect.poll(async () => (await grid(left.address)).cols).toBeLessThan(cols);
    await scroll.evaluate((element) => {
      element.scrollTop = 0;
    });
    await expect.poll(() => painted(canvas)).toContain("filler 0");
    await clickOutput(left.address, path);
    await expectPeekContentAndClose("CELL_DIR_A_CONTENT");

    await canvasFor(right.address).click({ position: { x: 4, y: 6 } });
    await expect.poll(() => ownsInput(right.address)).toBe(true);
    right.output(secondDirectory, "\x1b[2J\x1b[H" + reportCwd(secondDirectory) + path);
    await clickOutput(right.address, path);
    await expectPeekContentAndClose("CELL_DIR_B_CONTENT");

    const spacedDirectoryPath = "src/notes and designs/设计.txt";
    mkdirSync(join(secondDirectory, "src", "notes and designs"), { recursive: true });
    writeFileSync(join(secondDirectory, spacedDirectoryPath), "SPACED_DIR_CONTENT\n");
    right.output(secondDirectory, "\x1b[2J\x1b[H" + spacedDirectoryPath);
    await clickOutput(right.address, spacedDirectoryPath);
    await expectPeekContentAndClose("SPACED_DIR_CONTENT");

    const rightCols = (await grid(right.address)).cols;
    const firstPart = `src/${"x".repeat(rightCols - 4)}`;
    const secondPart = " 设计 notes.txt";
    const wrappedPath = firstPart + secondPart;
    writeFileSync(join(secondDirectory, wrappedPath), "WRAPPED_REL_CONTENT\n");
    right.output(secondDirectory, "\x1b[2J\x1b[H" + reportCwd(secondDirectory) + wrappedPath);
    await clickOutput(right.address, firstPart);
    await expectPeekContentAndClose("WRAPPED_REL_CONTENT");
    await clickOutput(right.address, secondPart);
    await expectPeekContentAndClose("WRAPPED_REL_CONTENT");

    right.output(
      secondDirectory,
      "\x1b[2J\x1b[H" + firstPart + "\r\n" + secondPart + "\r\nhard break",
    );
    await expect.poll(() => painted(canvasFor(right.address))).toContain("hard break");
    await clickOutput(right.address, firstPart, false);
    await clickOutput(right.address, secondPart, false);
    await expect(peek).toHaveCount(0);

    const parentPath = "../a/.scratch/设计 notes.txt";
    right.output(secondDirectory, "\x1b[2J\x1b[H" + parentPath);
    await clickOutput(right.address, parentPath);
    await expectPeekContentAndClose("CELL_DIR_A_CONTENT");

    const dotPath = `./${path}`;
    right.output(secondDirectory, "\x1b[2J\x1b[H" + dotPath);
    await clickOutput(right.address, dotPath);
    await expectPeekContentAndClose("CELL_DIR_B_CONTENT");

    // A cold attach reconstructs screen text before emitting the latest OSC 7: unknown provenance.
    await page.reload();
    await page.getByRole("tab", { name: "Output directories" }).click();
    await clickOutput(right.address, dotPath, false);
    await expect(peek).toHaveCount(0);

    right.output(
      secondDirectory,
      "\x1b[2J\x1b[H" + reportCwd(secondDirectory) + dotPath + "\r\nlive directory report",
    );
    await expect.poll(() => painted(canvasFor(right.address))).toContain("live directory report");
    await clickOutput(right.address, dotPath);
    await expectPeekContentAndClose("CELL_DIR_B_CONTENT");
  } finally {
    await cleanUp(
      () => app?.close(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
