import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { expect, test, type Locator, type Page } from "@playwright/test";
import { z } from "zod";

import { samplePng } from "./clipboard-image-fixture.ts";
import {
  holdCorePut,
  machineProbeName,
  withClipboardMachine,
} from "./clipboard-machine-fixture.ts";
import { cleanUp, evidenceDir, layoutRpc, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { nativeKey } from "./desktop-keyboard.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

const hc = process.env.SIGO_TEST_HC;

test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: "dark" });

const uploadStrip = (page: Page) => page.locator('[data-slot="terminal-file-upload"]');

function pastedPaths(...paths: string[]) {
  const quoted = paths.map((path) => `'${path.replaceAll("'", "'\\''")}'`).join(" ");
  return Buffer.from(`\x1b[200~${quoted} \x1b[201~`).toString("hex");
}

async function openTerminal(
  page: Page,
  terminal = machineProbeName,
  confirm?: () => Promise<void>,
) {
  await page.getByRole("link", { name: terminal, exact: true }).click();
  await confirm?.();
  const screen = page
    .locator('[data-layout-pane="probe-pane"]')
    .getByRole("region", { name: "Terminal screen" });
  await screen.press("Enter");
  const input = page.getByRole("textbox", { name: "Terminal input" });
  await expect(input).toBeFocused();
  return screen;
}

type DropItem = { name: string; text?: string; size?: number; folder?: boolean };

async function dispatchFiles(screen: Locator, step: "hover" | "drop", items: DropItem[]) {
  await screen.evaluate(
    (target, { step, items }) => {
      const dataTransfer = new DataTransfer();
      for (const { name, text, size } of items)
        dataTransfer.items.add(new File([size ? new Uint8Array(size) : (text ?? "")], name));
      // A synthetic DataTransfer can only hold File objects. Mark the directory at the platform entry API boundary.
      const folders = new Set(items.filter(({ folder }) => folder).map(({ name }) => name));
      const nativeEntry = DataTransferItem.prototype.webkitGetAsEntry;
      try {
        if (folders.size) {
          Object.defineProperty(DataTransferItem.prototype, "webkitGetAsEntry", {
            value(this: DataTransferItem) {
              const name = this.getAsFile()?.name;
              if (name && folders.has(name)) return { isDirectory: true, name };
              return nativeEntry.call(this);
            },
          });
        }
        for (const type of step === "hover" ? ["dragenter", "dragover"] : ["drop"])
          target.dispatchEvent(
            new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }),
          );
      } finally {
        if (folders.size) DataTransferItem.prototype.webkitGetAsEntry = nativeEntry;
      }
    },
    { step, items },
  );
}

test("uploads a Web file to a Remote machine and inserts the landed path without Enter", async ({
  page,
}) => {
  test.skip(!hc, "Requires two isolated real cores and PTY probes");
  await withClipboardMachine(hc!, async ({ root, source, destination, targetFiles, hostFiles }) => {
    await seedSinglePaneSpace(destination.socketPath);
    const local = await startLocalEnvironment({ root, coreSocket: source.socketPath });
    try {
      await local.signIn(page);
      await page.goto(local.href);
      const screen = await openTerminal(page);
      const before = await destination.probe();
      const host = await source.probe();
      const files = [{ name: "report.log", text: "terminal file bytes" }];
      await dispatchFiles(screen, "hover", files);
      const overlay = page.getByRole("region", { name: "Release to send file" });
      await expect(overlay).toContainText("Upload to target and insert path");
      await expect(overlay).toContainText("Won't press Enter");
      await page.screenshot({ path: join(evidenceDir("SIGO-602"), "remote-drop.dark.png") });
      await dispatchFiles(screen, "drop", files);
      await expect(page.getByText("Path inserted", { exact: true })).toBeVisible();
      await page.screenshot({ path: join(evidenceDir("SIGO-602"), "done.dark.png") });
      const path = join(targetFiles, "report.log");
      const input = pastedPaths(path);
      await expect.poll(destination.probe).toMatchObject({ keys: before.keys + input });
      expect(readFileSync(path, "utf8")).toBe("terminal file bytes");
      expect(await source.probe()).toMatchObject({ keys: host.keys });
      expect(existsSync(hostFiles) ? readdirSync(hostFiles) : []).toEqual([]);
      writeFileSync(
        join(evidenceDir("SIGO-602"), "machine-file-upload.json"),
        JSON.stringify(
          {
            before,
            after: await destination.probe(),
            host,
            path,
            input,
          },
          null,
          2,
        ),
      );
    } finally {
      await local.dispose();
    }
  });
});

test("a Web drop focuses an unowned split pane and inserts only into its PTY", async ({ page }) => {
  test.skip(!hc, "Requires an isolated real core and two PTY probes");
  const root = mkdtempSync("/tmp/sigo-split-file-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  try {
    const started = await startCore(join(root, "core files"), "source-probe", undefined, {
      extraTerminals: ["destination-probe"],
    });
    core = started;
    const [destination] = started.extraAddresses;
    if (!destination || !started.probeExtra) throw new Error("Split probe did not start.");
    const targetProbe = started.probeExtra;
    const reply = await layoutRpc(started.socketPath, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "probe-space",
            name: "Upload workspace",
            folder: "",
            tabs: [
              {
                id: "probe-tab",
                name: "Upload tab",
                root: {
                  id: "split",
                  type: "row",
                  children: [
                    { id: "probe-pane", type: "block", content: { terminal: "t7" } },
                    { id: "destination-pane", type: "block", content: { terminal: destination } },
                  ],
                },
              },
            ],
          },
        ],
      },
    });
    expect(reply.result).toEqual({ version: 1 });
    // A background browser has visible panes but acquires no automatic attention lease.
    await page.addInitScript(() =>
      Object.defineProperty(document, "hasFocus", { value: () => false }),
    );
    local = await startLocalEnvironment({ root, coreSocket: started.socketPath });
    await local.signIn(page);
    await page.goto(local.href);
    await page.getByRole("button", { name: "Upload workspace", exact: true }).click();
    const source = page.locator('[data-layout-pane="probe-pane"]');
    const target = page.locator('[data-layout-pane="destination-pane"]');
    await source.getByRole("region", { name: "Terminal screen" }).press("Enter");
    const sourceInput = source.getByRole("textbox", { name: "Terminal input" });
    await expect(sourceInput).toBeFocused();
    const before = await started.probe();
    await sourceInput.press("x");
    const sourceKeys = before.keys + "78";
    await expect.poll(started.probe).toMatchObject({ keys: sourceKeys });
    await expect(source.locator('[data-slot="pane-card"]')).toHaveAttribute("data-focused", "true");
    await expect(target.locator('[data-slot="pane-card"]')).toHaveAttribute(
      "data-focused",
      "false",
    );
    const screen = target.getByRole("region", { name: "Terminal screen" });
    const files = [{ name: "split.log", text: "destination" }];
    await dispatchFiles(screen, "hover", files);
    await expect(page.getByRole("region", { name: "Release to send file" })).toContainText(
      /Upload to .+ and insert path/u,
    );
    await dispatchFiles(screen, "drop", files);
    await expect(target.locator('[data-slot="pane-card"]')).toHaveAttribute("data-focused", "true");
    await expect(target.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
    await expect(uploadStrip(page)).toContainText("Path inserted");
    const path = join(
      root,
      "core files",
      "herdr-core",
      "core files",
      "files",
      destination,
      "split.log",
    );
    const bytes = Buffer.from(`'${path}' `).toString("hex");
    await expect.poll(() => targetProbe(0)).toMatchObject({ keys: bytes });
    const sourceAfter = await started.probe();
    expect(sourceAfter).toMatchObject({ keys: sourceKeys });
    expect(readFileSync(path, "utf8")).toBe("destination");
    writeFileSync(
      join(evidenceDir("SIGO-599"), "unowned-split-drop.json"),
      JSON.stringify(
        { sourceKeys, sourceAfter, destination: await targetProbe(0), path, bytes },
        null,
        2,
      ),
    );
  } finally {
    await cleanUp(
      () => local?.dispose(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("rejects unsupported items and inserts the landed paths together in drop order", async ({
  page,
}) => {
  test.skip(!hc, "Requires two isolated real cores and PTY probes");
  await withClipboardMachine(hc!, async ({ root, source, destination, targetFiles }) => {
    await seedSinglePaneSpace(destination.socketPath);
    const local = await startLocalEnvironment({ root, coreSocket: source.socketPath });
    try {
      await local.signIn(page);
      await page.goto(local.href);
      const screen = await openTerminal(page);
      const before = await destination.probe();
      await dispatchFiles(screen, "drop", [
        { name: "second.log", text: "this goes first" },
        { name: "logs", folder: true },
        { name: "first.log", text: "this goes second" },
      ]);
      await expect(uploadStrip(page)).toContainText("2 paths inserted");
      await expect(uploadStrip(page)).toContainText(
        "Folders can only be inserted into terminals on this computer",
      );
      const paths = [join(targetFiles, "second.log"), join(targetFiles, "first.log")];
      expect(readFileSync(paths[0]!, "utf8")).toBe("this goes first");
      expect(readFileSync(paths[1]!, "utf8")).toBe("this goes second");
      await expect
        .poll(destination.probe)
        .toMatchObject({ keys: before.keys + pastedPaths(...paths) });
      expect(readdirSync(targetFiles).toSorted()).toEqual(["first.log", "second.log"]);
      await page.screenshot({ path: join(evidenceDir("SIGO-602"), "batch.dark.png") });
    } finally {
      await local.dispose();
    }
  });
});

test("pastes ordered Finder files into a Remote machine and reports rejected items", async ({
  page,
}) => {
  test.skip(!hc, "Requires two isolated real cores and PTY probes");
  await withClipboardMachine(hc!, async ({ root, source, destination, targetFiles, hostFiles }) => {
    await seedSinglePaneSpace(destination.socketPath);
    const local = await startLocalEnvironment({ root, coreSocket: source.socketPath });
    try {
      await page.addInitScript(() => {
        const selectionId = crypto.randomUUID();
        const first = crypto.randomUUID();
        const last = crypto.randomUUID();
        Reflect.set(window, "desktopWorkbench", {
          service: null,
          titleBar: "native",
          secureChannel: {
            connect(request: string) {
              window.postMessage(
                {
                  sigo: "secure-channel-link",
                  request,
                  link: { kind: "websocket", origin: location.origin },
                },
                location.origin,
              );
            },
          },
          shortcuts: { sync: async () => {}, onCommand: () => () => {} },
          account: async () => ({ kind: "signed_out" }),
          environments: async () => undefined,
          onHostDaemonChange: () => () => {},
          onAccountChange: () => () => {},
          clipboard: {
            read: async (mode: unknown) =>
              mode === "upload"
                ? {
                    kind: "file-selection",
                    selectionId,
                    items: [
                      { kind: "file", id: first, name: "second.log", size: 5 },
                      { kind: "folder", name: "logs" },
                      { kind: "too-large", name: "large.log" },
                      { kind: "file", id: last, name: "first.log", size: 4 },
                    ],
                  }
                : { kind: "text", text: "not file paths" },
            readFile: async (selection: string, item: string) => {
              if (selection !== selectionId || (item !== first && item !== last))
                throw new Error("Wrong clipboard selection.");
              return {
                kind: "bytes",
                bytes: new TextEncoder().encode(item === first ? "alpha" : "beta"),
              };
            },
          },
        });
      });
      await local.signIn(page);
      await page.goto(local.href);
      await openTerminal(page);
      const before = await destination.probe();
      const host = await source.probe();
      await page
        .getByRole("textbox", { name: "Terminal input" })
        .press(process.platform === "darwin" ? "Meta+v" : "Control+Shift+v");
      await expect(uploadStrip(page)).toContainText("2 paths inserted");
      await expect(uploadStrip(page)).toContainText(
        "Folders can only be inserted into terminals on this computer",
      );
      await expect(uploadStrip(page)).toContainText("large.log exceeds the 8 MiB limit.");
      const paths = [join(targetFiles, "second.log"), join(targetFiles, "first.log")];
      expect(readFileSync(paths[0]!, "utf8")).toBe("alpha");
      expect(readFileSync(paths[1]!, "utf8")).toBe("beta");
      await expect
        .poll(destination.probe)
        .toMatchObject({ keys: before.keys + pastedPaths(...paths) });
      expect(await source.probe()).toMatchObject({ keys: host.keys });
      expect(existsSync(hostFiles) ? readdirSync(hostFiles) : []).toEqual([]);
    } finally {
      await local.dispose();
    }
  });
});

test("cancels a pending Remote machine upload without delivering PTY input", async ({ page }) => {
  test.skip(!hc, "Requires two isolated real cores and PTY probes");
  await withClipboardMachine(hc!, async ({ root, source, destination, targetFiles }) => {
    await seedSinglePaneSpace(destination.socketPath);
    const proxy = await holdCorePut(join(root, "file-upload.sock"), source.socketPath);
    let local: LocalEnvironment | undefined;
    try {
      local = await startLocalEnvironment({ root, coreSocket: proxy.socket });
      await page.addInitScript({
        path: createRequire(import.meta.url).resolve("axe-core/axe.min.js"),
      });
      await local.signIn(page);
      await page.goto(local.href);
      const screen = await openTerminal(page);
      const before = await destination.probe();
      await dispatchFiles(screen, "drop", [{ name: "will-cancel.log", size: 100_000 }]);
      await expect.poll(proxy.release).toBeTruthy();
      const strip = uploadStrip(page);
      await expect(strip).toContainText("Finishing upload");
      await expect(strip.getByRole("progressbar")).not.toHaveAttribute("aria-valuenow", /.+/u);
      await page.screenshot({ path: join(evidenceDir("SIGO-602"), "uploading.dark.png") });
      expect(
        await strip.evaluate(async (element) => {
          const axe = Reflect.get(window, "axe") as typeof import("axe-core");
          return (await axe.run(element, { runOnly: ["wcag2a", "wcag2aa"] })).violations;
        }),
      ).toEqual([]);
      await strip.getByRole("button", { name: "Cancel" }).click();
      await expect(strip).toContainText("Upload canceled. No paths were inserted.");
      await expect.poll(proxy.heldConnectionClosed).toBe(true);
      proxy.release()?.();
      expect(await destination.probe()).toMatchObject({ keys: before.keys });
      expect(existsSync(targetFiles) ? readdirSync(targetFiles) : []).toEqual([]);
      await page.getByRole("textbox", { name: "Terminal input" }).press("x");
      await expect.poll(destination.probe).toMatchObject({ keys: before.keys + "78" });
    } finally {
      await cleanUp(
        () => local?.dispose(),
        () => proxy.stop(),
      );
    }
  });
});

test("drops into a Web terminal on this computer through the upload flow", async ({ page }) => {
  test.skip(!hc, "Requires an isolated real core and PTY probe");
  const root = mkdtempSync("/tmp/sigo-file-upload-");
  const coreRoot = join(root, "core files");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  try {
    const started = await startCore(coreRoot, "file-upload-probe", undefined, {
      mode: "bracketed-paste",
    });
    core = started;
    await seedSinglePaneSpace(core.socketPath);
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    await local.signIn(page);
    await page.goto(local.href);
    const screen = await openTerminal(page, "file-upload-probe");
    const before = await core.probe();
    const size = 8 * 1024 * 1024;
    await dispatchFiles(screen, "drop", [{ name: "large.log", size: size + 1 }]);
    const status = uploadStrip(page);
    await expect(status).toContainText("large.log exceeds the 8 MiB limit.");
    await expect(status.getByRole("button", { name: "Choose again…" })).toBeVisible();
    expect(await core.probe()).toMatchObject({ keys: before.keys });
    await page.screenshot({ path: join(evidenceDir("SIGO-602"), "failed.dark.png") });
    const chooser = page.waitForEvent("filechooser");
    await status.getByRole("button", { name: "Choose again…" }).click();
    await (
      await chooser
    ).setFiles([
      {
        name: "at-limit.log",
        mimeType: "application/octet-stream",
        buffer: Buffer.alloc(size, 0x61),
      },
      { name: "empty.log", mimeType: "application/octet-stream", buffer: Buffer.alloc(0) },
    ]);
    const filesDir = join(coreRoot, "herdr-core", "core files", "files", "t7");
    const paths = [join(filesDir, "at-limit.log"), join(filesDir, "empty.log")];
    await expect(status).toContainText("2 paths inserted");
    await expect.poll(started.probe).toMatchObject({ keys: before.keys + pastedPaths(...paths) });
    expect(readFileSync(paths[0]!).equals(Buffer.alloc(size, 0x61))).toBe(true);
    expect(readFileSync(paths[1]!)).toEqual(Buffer.alloc(0));
  } finally {
    await cleanUp(
      () => local?.dispose(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("refuses an upload after control changes during the drag", async ({ page, browser }) => {
  test.skip(!hc, "Requires two isolated real cores and PTY probes");
  await withClipboardMachine(hc!, async ({ root, source, destination, targetFiles }) => {
    await seedSinglePaneSpace(destination.socketPath);
    const local = await startLocalEnvironment({ root, coreSocket: source.socketPath });
    const other = await browser.newPage({ viewport: { width: 640, height: 720 } });
    try {
      await local.signIn(page);
      await page.goto(local.href);
      const screen = await openTerminal(page);
      const before = await destination.probe();
      const items = [{ name: "displaced.log", text: "do not upload" }];
      const overlay = page.getByRole("region", { name: "Release to send file" });
      await dispatchFiles(screen, "hover", items);
      await expect(overlay).toContainText("Upload to target and insert path");
      await local.signIn(other);
      await other.goto(local.href);
      await openTerminal(other);
      const otherInput = page.locator('[data-slot="pane-other-input"]');
      await expect(otherInput).toContainText("just typed");
      await dispatchFiles(screen, "hover", items);
      await expect(overlay).toContainText("Take control to insert");
      await page.screenshot({ path: join(evidenceDir("SIGO-602"), "observing-drop.dark.png") });
      await dispatchFiles(screen, "drop", items);
      await expect(uploadStrip(page)).toContainText(/.+ just took control of this terminal/);
      expect(await destination.probe()).toMatchObject({ keys: before.keys });
      expect(existsSync(targetFiles) ? readdirSync(targetFiles) : []).toEqual([]);
    } finally {
      await cleanUp(
        () => other.close(),
        () => local.dispose(),
      );
    }
  });
});

test("uploads a Web drop through Relay to another Computer", async ({ page, browser }) => {
  test.skip(!hc, "Requires a trusted browser and an isolated real core");
  test.setTimeout(60_000);
  const root = mkdtempSync("/tmp/sigo-relay-file-");
  const coreRoot = join(root, "relayed core");
  const name = "relay-file-probe";
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let linked: LinkedEnvironment | undefined;
  try {
    const started = await startCore(coreRoot, name, undefined, { mode: "bracketed-paste" });
    core = started;
    await seedSinglePaneSpace(core.socketPath);
    const account = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });
    linked = account;
    await account.signIn(page);
    await page.goto(account.remoteHref);
    const screen = await openTerminal(page, name, () => account.confirmDevices(page));
    const input = page.getByRole("textbox", { name: "Terminal input" });
    await input.press("x");
    await expect.poll(started.probe).toMatchObject({ keys: expect.stringMatching(/78$/u) });
    const before = await started.probe();
    await dispatchFiles(screen, "drop", [{ name: "relay.log", text: "through the relay" }]);
    await expect(uploadStrip(page)).toContainText("Path inserted");
    const path = join(coreRoot, "herdr-core", "relayed core", "files", "t7", "relay.log");
    expect(readFileSync(path, "utf8")).toBe("through the relay");
    await expect.poll(started.probe).toMatchObject({ keys: before.keys + pastedPaths(path) });
  } finally {
    await cleanUp(
      () => linked?.dispose(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("uploads a Desktop drop to a Remote machine and inserts a POSIX path @desktop", async () => {
  test.skip(
    !hc || process.env.SIGO_TEST_DESKTOP !== "1",
    "Requires Electron and two isolated real cores",
  );
  test.setTimeout(75_000);
  await withClipboardMachine(hc!, async ({ root, source, destination, targetFiles }) => {
    await seedSinglePaneSpace(destination.socketPath);
    const app = await launchDesktop(root, undefined, { env: { HC_SOCKET: source.socketPath } });
    try {
      const page = await app.firstWindow();
      const screen = await openTerminal(page);
      const before = await destination.probe();
      await dispatchFiles(screen, "drop", [{ name: "desktop.log", text: "desktop data" }]);
      await expect(uploadStrip(page)).toContainText("Path inserted");
      const path = join(targetFiles, "desktop.log");
      expect(readFileSync(path, "utf8")).toBe("desktop data");
      await expect.poll(destination.probe).toMatchObject({ keys: before.keys + pastedPaths(path) });
      writeFileSync(
        join(evidenceDir("SIGO-602"), "desktop-file-upload.json"),
        JSON.stringify({ before, after: await destination.probe(), path }, null, 2),
      );
    } finally {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
      await expect.poll(() => app.windows().length).toBe(0);
      await app.close();
    }
  });
});

test("Desktop pastes Finder files into a Remote machine through the clipboard IPC @desktop", async () => {
  test.skip(
    !hc || process.env.SIGO_TEST_DESKTOP !== "1" || process.platform !== "darwin",
    "Requires macOS Electron and two isolated real cores",
  );
  test.setTimeout(75_000);
  await withClipboardMachine(hc!, async ({ root, source, destination, targetFiles, hostFiles }) => {
    await seedSinglePaneSpace(destination.socketPath);
    const file = join(root, "report.log");
    const image = join(root, "copy.png");
    const folder = join(root, "logs");
    const large = join(root, "large.log");
    const fifo = join(root, "selection.pipe");
    writeFileSync(file, "native Finder data");
    writeFileSync(image, samplePng);
    mkdirSync(folder);
    writeFileSync(large, "");
    truncateSync(large, 8 * 1024 * 1024 + 1);
    execFileSync("mkfifo", [fifo]);
    const app = await launchDesktop(root, undefined, { env: { HC_SOCKET: source.socketPath } });
    try {
      await app.evaluate(
        ({ clipboard, ClipboardItem }, paths) => {
          // Stub the native boundary with Finder's file URL items and fallback text; keep the system clipboard untouched.
          Object.defineProperty(clipboard, "read", {
            configurable: true,
            value: async () =>
              paths.map(
                (path) =>
                  new ClipboardItem({
                    "text/uri-list": new Blob([path + "\r\n"], { type: "text/uri-list" }),
                    "text/plain": path,
                  }),
              ),
          });
        },
        [file, folder, large, fifo, image].map((path) => pathToFileURL(path).href),
      );
      const page = await app.firstWindow();
      await openTerminal(page);
      await expect
        .poll(() =>
          app.evaluate(({ app: electron, BrowserWindow }) => {
            const view = BrowserWindow.getAllWindows()[0];
            if (!view) return false;
            if (!view.isFocused()) {
              electron.focus({ steal: true });
              view.focus();
              view.webContents.focus();
            }
            return view.isFocused();
          }),
        )
        .toBe(true);
      const bridgeAttempt = await page.evaluate(async (rawPath) => {
        const host: unknown = Reflect.get(window, "desktopWorkbench");
        if (!host || typeof host !== "object" || !("clipboard" in host)) return;
        const bridge = host.clipboard;
        if (
          !bridge ||
          typeof bridge !== "object" ||
          !("read" in bridge) ||
          typeof bridge.read !== "function" ||
          !("readFile" in bridge) ||
          typeof bridge.readFile !== "function"
        )
          return;

        const selected: unknown = await bridge.read("upload");
        if (
          !selected ||
          typeof selected !== "object" ||
          !("selectionId" in selected) ||
          !("items" in selected) ||
          !Array.isArray(selected.items)
        )
          return;
        const item: unknown = selected.items[0];
        if (!item || typeof item !== "object" || !("id" in item)) return;
        let rawPathRejected = false;
        try {
          await bridge.readFile(selected.selectionId, rawPath);
        } catch {
          rawPathRejected = true;
        }
        await bridge.read("upload");
        const oldItem: unknown = await bridge.readFile(selected.selectionId, item.id);
        return { selected, oldItem, rawPathRejected };
      }, file);
      const result = z
        .object({
          selected: z.object({
            kind: z.literal("file-selection"),
            selectionId: z.uuid(),
            items: z.array(z.looseObject({ kind: z.string(), name: z.string() })),
          }),
          oldItem: z.object({ kind: z.literal("unavailable") }),
          rawPathRejected: z.literal(true),
        })
        .parse(bridgeAttempt);
      expect(result.selected.items).toEqual([
        { kind: "file", id: expect.any(String), name: "report.log", size: 18 },
        { kind: "folder", name: "logs" },
        { kind: "too-large", name: "large.log" },
        { kind: "unavailable", name: "selection.pipe" },
        { kind: "file", id: expect.any(String), name: "copy.png", size: samplePng.length },
      ]);
      const before = await destination.probe();
      const host = await source.probe();
      await nativeKey(app, "V", ["meta"]);
      await expect(uploadStrip(page)).toContainText("2 paths inserted");
      await expect(uploadStrip(page)).toContainText("large.log exceeds the 8 MiB limit.");
      await expect(uploadStrip(page)).toContainText("selection.pipe could not be read.");
      const paths = [join(targetFiles, "report.log"), join(targetFiles, "copy.png")];
      expect(readFileSync(paths[0]!, "utf8")).toBe("native Finder data");
      expect(readFileSync(paths[1]!)).toEqual(samplePng);
      await expect
        .poll(destination.probe)
        .toMatchObject({ keys: before.keys + pastedPaths(...paths) });
      expect(await source.probe()).toMatchObject({ keys: host.keys });
      expect(existsSync(hostFiles) ? readdirSync(hostFiles) : []).toEqual([]);
      const finderPaste = await destination.probe();
      await app.evaluate(({ clipboard }) => {
        Object.defineProperty(clipboard, "read", { value: async () => [] });
        Object.defineProperty(clipboard, "readText", { value: () => "plain text" });
      });
      await nativeKey(app, "V", ["control"]);
      const rawPasteKeys = finderPaste.keys + "16";
      await expect.poll(destination.probe).toMatchObject({ keys: rawPasteKeys });
      await nativeKey(app, "V", ["meta"]);
      const text = Buffer.from("\x1b[200~plain text\x1b[201~").toString("hex");
      await expect.poll(destination.probe).toMatchObject({ keys: rawPasteKeys + text });
      writeFileSync(
        join(evidenceDir("SIGO-599"), "desktop-finder-file-upload.json"),
        JSON.stringify(
          { before, finderPaste, after: await destination.probe(), paths, host },
          null,
          2,
        ),
      );
    } finally {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
      await expect.poll(() => app.windows().length).toBe(0);
      await app.close();
    }
  });
});
