import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { cleanUp, coreRpc, layoutRpc, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import {
  chooseMenuItem,
  clickFileLine,
  clickView,
  expectViewVisible,
  openMenuFrom,
} from "./desktop-native-ui.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

// From Files to a terminal or a pane (`DU-017`, SIGO-1196) on a real isolated core: a path, a line
// reference or a picked file lands at the prompt of the focused terminal without Enter, and a file
// opens as a pane of the shared layout. The keys of the Files list and File Peek (SIGO-1227) go
// through the same window.

const hc = process.env.SIGO_TEST_HC;
const PANE = "terminal";
const PROMPT = "READY> ";

const blockSchema = z.looseObject({
  content: z.looseObject({ file: z.looseObject({ path: z.string() }).optional() }).optional(),
  children: z.array(z.unknown()).optional(),
});

/** Paths of the file panes under `node` of the layout document. */
function filePanes(node: unknown): string[] {
  const { content, children = [] } = blockSchema.parse(node);
  return [...(content?.file ? [content.file.path] : []), ...children.flatMap(filePanes)];
}

const layoutDocSchema = z.object({
  value: z.object({
    spaces: z.array(z.object({ tabs: z.array(z.object({ root: z.unknown() })) })),
  }),
});

test("Files put a path, lines and a picked file at the prompt, and open a file as a pane @desktop-native", async () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64" || !hc,
    "Requires Apple Silicon macOS Native Desktop and isolated real herdr-core.",
  );
  test.setTimeout(120_000);

  const temp = realpathSync(mkdtempSync("/tmp/sigo-fa-"));
  const repo = join(temp, "r");
  const file = join(repo, "a b.txt");
  const other = join(repo, "c.txt");
  const picked = join(temp, "it's.txt");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let app: NativeDesktopSession | undefined;
  try {
    mkdirSync(join(repo, "docs"), { recursive: true });
    writeFileSync(file, "one\ntwo\nthree\nfour\nfive\n");
    writeFileSync(other, "another file\n");
    writeFileSync(picked, "picked\n");

    const coreRoot = join(temp, "core");
    const socket = join(coreRoot, "herdr-core", "default.sock");
    core = await startCore(coreRoot, "files-actions", socket, { probeCwd: temp });
    const run = await coreRpc(socket, "terminal.run", {
      argv: ["/usr/bin/env", "ENV=", `PS1=${PROMPT}`, "/bin/sh", "-i"],
      cwd: repo,
      name: "prompt",
      no_parent: true,
      no_notify: true,
    });
    const { address } = z.object({ address: z.string() }).parse(run.result);
    const root = { id: PANE, type: "block", content: { terminal: address } };
    await layoutRpc(socket, "doc.set", {
      version: 0,
      value: { spaces: [{ id: "space", name: "Files", tabs: [{ id: "tab", root }] }] },
    });

    app = await launchNativeDesktop(join(temp, "desktop"), {
      coreSocket: socket,
      env: { SIGO_HOST_DAEMON_BIN: compiledSigo(), SIGO_MANAGE_HOST_DAEMON: "1" },
    });
    const { client } = app;

    /** Everything the terminal shows. A long line continues on the next row. */
    const screen = async () => (await client.paneGridText(PANE)).lines.join("").trimEnd();
    /** Presses a key while `holder` has the keyboard: the terminal, or a view of the window. */
    const press = async (
      text: string,
      keyCode: number,
      { modifier, holder = PANE }: { modifier?: "command" | "control"; holder?: string } = {},
    ) =>
      expect
        .poll(() =>
          client.call("test.window.keyDown", {
            windowPaneId: PANE,
            expectedPaneId: holder,
            text,
            keyCode,
            ...(modifier && { [modifier]: true }),
          }),
        )
        .toEqual({ firstResponderPaneId: holder });
    /** Enter would print a second prompt, so the whole screen is the prompt and `typed`. */
    const expectPrompt = async (typed: string) =>
      expect.poll(screen, { timeout: 15_000 }).toBe(`${PROMPT}${typed}`.trimEnd());
    const clearPrompt = async () => {
      await press("\u0015", 32, { modifier: "control" });
      await expectPrompt("");
    };
    const screenshot = (name: string) =>
      client.windowScreenshot({ path: test.info().outputPath(name) });
    const layoutFiles = async () =>
      layoutDocSchema
        .parse((await layoutRpc(socket, "doc.get")).result)
        .value.spaces.flatMap(({ tabs }) => tabs.flatMap((tab) => filePanes(tab.root)));

    await expectPrompt("");
    await clickView(client, `pane-files-${PANE}`);

    await test.step("Insert path puts the escaped absolute path at the prompt", async () => {
      const rows = await openMenuFrom(client, "files-tree-row-a b.txt", "right");
      expect(rows).toContain("Open as pane");
      expect(rows).toContain("Open in editor");
      const insert = rows.find((row) => row.startsWith("Insert path"));
      if (!insert) throw new Error("the row menu has no Insert path");
      await chooseMenuItem(client, insert);
      await expectPrompt(`'${file}'`);
      await clearPrompt();
    });

    await test.step("Command+Enter in File Peek puts the selected lines at the prompt", async () => {
      await clickView(client, "files-tree-row-a b.txt");
      await clickFileLine(client, "file-peek-code", 2);
      await clickFileLine(client, "file-peek-code", 4);
      await expectViewVisible(client, "file-peek-selection-toolbar");
      // File Peek has the keyboard while it is open, and closing it gives the keyboard back.
      await press("\r", 36, { modifier: "command", holder: "shell" });
      await expectPrompt("a b.txt:2-4");
      await screenshot("selection.png");
      await clickView(client, "file-peek-close");
      await clearPrompt();
    });

    await test.step("Insert file puts the picked file at the prompt, and Cancel does nothing", async () => {
      await client.call("test.openPanel.setFile", { path: null });
      await openMenuFrom(client, `pane-title-button-${PANE}`);
      await chooseMenuItem(client, "Insert file…");
      await expectPrompt("");
      await client.call("test.openPanel.setFile", { path: picked });
      await openMenuFrom(client, `pane-title-button-${PANE}`);
      await chooseMenuItem(client, "Insert file…");
      await expectPrompt(`'${join(temp, String.raw`it'\''s.txt`)}'`);
      await clearPrompt();
    });

    await test.step("Open as pane adds one file pane and closes File Peek", async () => {
      expect(await layoutFiles()).toEqual([]);
      await clickView(client, "files-tree-row-a b.txt");
      await clickView(client, "file-peek-open-as-pane");
      await expect.poll(layoutFiles, { timeout: 15_000 }).toEqual([file]);
      await expect
        .poll(() => client.call("test.window.elementText", { testId: "file-peek-code" }))
        .toEqual({ text: null });
      // The same file again goes to the pane that already shows it.
      await openMenuFrom(client, "files-tree-row-a b.txt", "right");
      await chooseMenuItem(client, "Open as pane");
      await expect.poll(async () => (await client.layoutSnapshot()).focusedPaneId).not.toBe(PANE);
      expect(await layoutFiles()).toEqual([file]);
      await screenshot("file-pane.png");
    });

    await test.step("Space opens File Peek, an arrow key changes its file, and Enter opens a pane", async () => {
      const inList = { holder: "shell" };
      // AppKit names an arrow key by its key code; the text only has to be one ASCII character.
      const down = async () => press("d", 125, inList);
      const up = async () => press("u", 126, inList);
      const peeked = () => client.call("test.window.elementText", { testId: "file-peek-code" });
      const expectPeek = (text: string) =>
        expect
          .poll(async () => JSON.stringify(await peeked()), { timeout: 15_000 })
          .toContain(text);
      const expectClosed = () => expect.poll(peeked).toEqual({ text: null });

      // A click on a folder gives the keyboard to the list; the files follow it.
      await clickView(client, "files-tree-row-docs");
      await down();
      await down();
      await press(" ", 49, inList);
      await expectPeek("another file");
      await up();
      await expectPeek("three");
      await screenshot("peek-keyboard.png");
      await press(" ", 49, inList);
      await expectClosed();

      await down();
      await press("\r", 36, inList);
      await expect.poll(layoutFiles, { timeout: 15_000 }).toContain(other);
      expect(await layoutFiles()).toHaveLength(2);
      await screenshot("enter-pane.png");
    });
  } finally {
    await cleanUp(
      () => app?.close(),
      () => core?.stop(),
      () => rmSync(temp, { recursive: true, force: true }),
    );
  }
});
