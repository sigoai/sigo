import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { cleanUp, coreRpc, layoutRpc, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { chooseMenuItem, clickView, expectViewVisible, openMenuFrom } from "./desktop-native-ui.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

// From Files to a terminal or a pane (`DU-017`, SIGO-1196) on a real isolated core: a path, a line
// reference or a picked file lands at the prompt of the focused terminal without Enter, and a file
// opens as a pane of the shared layout.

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
  const file = join(repo, "a b.md");
  const picked = join(temp, "it's.txt");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let app: NativeDesktopSession | undefined;
  try {
    mkdirSync(repo);
    writeFileSync(file, "one\ntwo\nthree\nfour\nfive\n");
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
    const press = async (text: string, keyCode: number, modifier: "command" | "control") =>
      expect
        .poll(() =>
          client.call("test.window.keyDown", {
            windowPaneId: PANE,
            expectedPaneId: PANE,
            text,
            keyCode,
            [modifier]: true,
          }),
        )
        .toEqual({ firstResponderPaneId: PANE });
    /** Enter would print a second prompt, so the whole screen is the prompt and `typed`. */
    const expectPrompt = async (typed: string) =>
      expect.poll(screen, { timeout: 15_000 }).toBe(`${PROMPT}${typed}`.trimEnd());
    const clearPrompt = async () => {
      await press("\u0015", 32, "control");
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
      const rows = await openMenuFrom(client, "files-tree-row-a b.md", "right");
      expect(rows).toContain("Open as pane");
      expect(rows).toContain("Open in editor");
      const insert = rows.find((row) => row.startsWith("Insert path"));
      if (!insert) throw new Error("the row menu has no Insert path");
      await chooseMenuItem(client, insert);
      await expectPrompt(`'${file}'`);
      await clearPrompt();
    });

    await test.step("Command+Enter in File Peek puts the selected lines at the prompt", async () => {
      await clickView(client, "files-tree-row-a b.md");
      await clickView(client, "file-peek-line-2");
      await clickView(client, "file-peek-line-4");
      await expectViewVisible(client, "file-peek-selection-toolbar");
      await press("\r", 36, "command");
      await expectPrompt("a b.md:2-4");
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
      await clickView(client, "files-tree-row-a b.md");
      await clickView(client, "file-peek-open-as-pane");
      await expect.poll(layoutFiles, { timeout: 15_000 }).toEqual([file]);
      await expect
        .poll(() => client.call("test.window.elementText", { testId: "file-peek-code" }))
        .toEqual({ text: null });
      // The same file again goes to the pane that already shows it.
      await openMenuFrom(client, "files-tree-row-a b.md", "right");
      await chooseMenuItem(client, "Open as pane");
      await expect.poll(async () => (await client.layoutSnapshot()).focusedPaneId).not.toBe(PANE);
      expect(await layoutFiles()).toEqual([file]);
      await screenshot("file-pane.png");
    });
  } finally {
    await cleanUp(
      () => app?.close(),
      () => core?.stop(),
      () => rmSync(temp, { recursive: true, force: true }),
    );
  }
});
