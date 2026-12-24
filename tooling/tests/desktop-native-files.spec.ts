import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { cleanUp, coreRpc, layoutRpc, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { NativeTerminalInteractions } from "./desktop-native-terminal-client.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

// Files entry points against a real isolated core and Host daemon (`DU-013`, SIGO-1220), and their
// live updates from disk (SIGO-1207). The Files rail stays closed until the test opens it, so every
// target must come from the pane itself.

const hc = process.env.SIGO_TEST_HC;

const elementTextSchema = z.object({ text: z.string().nullable() });
const filesSchema = z.object({
  rail: z.object({ rootPath: z.string(), rootHandle: z.string(), error: z.string().nullable() }),
  peek: z.object({
    source: z.string(),
    kind: z.string(),
    path: z.string(),
    rootHandle: z.string(),
    environmentId: z.string(),
    highlightLine: z.number().nullable(),
    error: z.string().nullable(),
  }),
});

/** A change on disk has to be on screen this fast. */
const LIVE_UPDATE = { timeout: 2_000, intervals: [100] };

// A relative path resolves only against the directory its row was printed in, which Desktop learns
// from live OSC 7 output. The link is therefore printed once Desktop is attached.
const PRINT_LINK = String.raw`
import pathlib, sys, time
go = pathlib.Path(sys.argv[2])
while not go.exists():
    time.sleep(0.05)
sys.stdout.write("\x1b]7;" + sys.argv[1] + "\x07src/app.rs:2\r\n")
sys.stdout.flush()
time.sleep(3600)
`;

test("Files entry points read the pane's own core and follow the disk @desktop-native", async () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64" || !hc,
    "Requires Apple Silicon macOS Native Desktop and isolated real herdr-core.",
  );
  test.setTimeout(180_000);

  const temp = realpathSync(mkdtempSync("/tmp/sigo-files-"));
  const repo = join(temp, "repo");
  const file = join(repo, "src", "app.rs");
  const printLink = join(temp, "print-link");
  const missing = join(repo, "src", "missing.rs");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let app: NativeDesktopSession | undefined;
  try {
    mkdirSync(join(repo, "src"), { recursive: true });
    writeFileSync(file, "fn committed() {}\n");
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t.test", ...args]);
    git("init", "-q");
    git("add", ".");
    git("commit", "-q", "-m", "first");
    writeFileSync(file, "fn committed() {}\nfn edited_in_worktree() {}\n");

    const coreRoot = join(temp, "core");
    const socket = join(coreRoot, "herdr-core", "default.sock");
    core = await startCore(coreRoot, "files", socket, { probeCwd: temp });
    const run = await coreRpc(socket, "terminal.run", {
      argv: ["python3", "-u", "-c", PRINT_LINK, pathToFileURL(repo).href, printLink],
      cwd: repo,
      name: "link",
      no_parent: true,
      no_notify: true,
    });
    const { address } = z.object({ address: z.string() }).parse(run.result);
    const block = (id: string, content: object) => ({ id, type: "block", content });
    await layoutRpc(socket, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "space",
            name: "Files",
            tabs: [
              {
                id: "tab",
                root: {
                  id: "root",
                  type: "row",
                  children: [
                    block("terminal", { terminal: address }),
                    block("file", { file: { path: file } }),
                    block("missing", { file: { path: missing } }),
                  ],
                },
              },
            ],
          },
        ],
      },
    });

    app = await launchNativeDesktop(join(temp, "desktop"), {
      coreSocket: socket,
      env: { SIGO_HOST_DAEMON_BIN: compiledSigo(), SIGO_MANAGE_HOST_DAEMON: "1" },
    });
    const { client } = app;
    /** What the element shows; empty while no window shows it. */
    const read = async (testId: string) =>
      elementTextSchema.parse(await client.call("test.window.elementText", { testId })).text ?? "";
    const press = async (testId: string) =>
      expect
        .poll(() => client.call("test.window.clickElement", { testId }), { timeout: 25_000 })
        .toEqual({ clicked: true });
    const files = async () => filesSchema.parse(await client.call("files.snapshot"));

    await test.step("a file pane shows content and its diff, and a missing file shows an error", async () => {
      await expect
        .poll(() => read("file-pane-code-file"), { timeout: 30_000 })
        .toContain("fn edited_in_worktree() {}");
      await press("file-pane-tab-diff-file");
      await expect.poll(() => read("file-pane-content-file")).toContain("+1");
      await expect
        .poll(() => client.call("test.window.elementText", { testId: "file-pane-diff-file" }))
        .not.toEqual({ text: null });
      await expect.poll(() => read("file-pane-error-missing")).toContain("Could not open");
      expect(await read("file-pane-code-missing")).toBe("");
      await press("file-pane-tab-file-file");
    });

    await test.step("without the rail, a file pane shows a change on disk within 2 s", async () => {
      await expect.poll(() => read("file-pane-code-file")).toContain("fn edited_in_worktree() {}");
      writeFileSync(file, "fn committed() {}\nfn edited_in_worktree() {}\nfn for_the_pane() {}\n");
      await expect
        .poll(() => read("file-pane-code-file"), LIVE_UPDATE)
        .toContain("fn for_the_pane() {}");
      await expect.poll(() => read("file-pane-content-file")).toContain("+2");
    });
    const { environmentId } = await client.snapshot();

    await test.step("Cmd+click on a relative path is answered by FilesService", async () => {
      const ux = new NativeTerminalInteractions(client);
      let row = -1;
      writeFileSync(printLink, "");
      await expect
        .poll(async () => {
          const grid = await client.paneGridText("terminal");
          row = grid.lines.findIndex((line) => line.includes("src/app.rs:2"));
          return row;
        })
        .toBeGreaterThanOrEqual(0);
      const click = await ux.clickLink("terminal", 3, row);
      expect(click.outcome?.kind).toBe("filePeek");
      // Only Host registers a root and answers with a path relative to it. A closed peek is also
      // `text` without an error, so wait for the whole answer.
      await expect
        .poll(async () => (await files()).peek)
        .toMatchObject({
          source: "terminal",
          kind: "text",
          error: null,
          rootHandle: expect.stringMatching(/.+/u),
          path: "src/app.rs",
          environmentId,
          highlightLine: 2,
        });
      await expect.poll(() => read("file-peek-code")).toContain("fn edited_in_worktree() {}");
      await press("file-peek-close");
      await expect.poll(() => read("file-peek-code")).toBe("");
    });

    await test.step("the rail lists the repository and opens a file", async () => {
      await press("tab-files");
      await expect.poll(() => read("files-tree-list")).toContain("src");
      await press("files-tree-row-src");
      await press("files-tree-row-src/app.rs");
      await expect.poll(() => read("file-peek-code")).toContain("fn edited_in_worktree() {}");
      const { rail, peek } = await files();
      expect(rail).toMatchObject({ rootPath: repo, error: null });
      expect(peek).toMatchObject({ source: "rail", path: "src/app.rs", kind: "text" });
      await client.windowScreenshot({ path: test.info().outputPath("files.png") });
    });

    await test.step("the peek and the pane show the same change on disk within 2 s", async () => {
      writeFileSync(file, "fn committed() {}\nfn for_both() {}\n");
      await expect.poll(() => read("file-peek-code"), LIVE_UPDATE).toContain("fn for_both() {}");
      await expect
        .poll(() => read("file-pane-code-file"), LIVE_UPDATE)
        .toContain("fn for_both() {}");
    });

    await test.step("created and deleted files appear and disappear in the rail", async () => {
      const created = join(repo, "src", "created.rs");
      writeFileSync(created, "fn created() {}\n");
      await expect.poll(() => read("files-tree-list")).toContain("created.rs");
      rmSync(created);
      await expect.poll(() => read("files-tree-list")).not.toContain("created.rs");
    });

    await test.step("a deleted file keeps its content and is live again once it is back", async () => {
      rmSync(file);
      await expect.poll(() => read("file-peek-status-strip")).toContain("This file was deleted.");
      await expect
        .poll(() => read("file-pane-status-strip-file"))
        .toContain("This file was deleted.");
      expect(await read("file-peek-code")).toContain("fn for_both() {}");
      await client.windowScreenshot({ path: test.info().outputPath("deleted.png") });
      writeFileSync(file, "fn restored() {}\n");
      await expect.poll(() => read("file-peek-code")).toContain("fn restored() {}");
      await expect.poll(() => read("file-pane-status-strip-file")).toBe("");
    });

    await test.step("a restarted Host daemon is followed again without the user", async () => {
      const pid = (await client.daemonStatus()).daemon?.pid ?? 0;
      expect(pid).toBeGreaterThan(0);
      const before = (await files()).rail.rootHandle;
      process.kill(pid, "SIGKILL");
      writeFileSync(file, "fn written_while_away() {}\n");
      // The new daemon names the same folder with a new handle.
      await expect
        .poll(async () => (await files()).rail.rootHandle, { timeout: 40_000 })
        .not.toBe(before);
      await expect
        .poll(() => read("file-pane-code-file"), { timeout: 20_000 })
        .toContain("fn written_while_away() {}");
      await expect
        .poll(() => read("file-peek-code"), { timeout: 20_000 })
        .toContain("fn written_while_away() {}");
      writeFileSync(file, "fn live_again() {}\n");
      await expect.poll(() => read("file-pane-code-file")).toContain("fn live_again() {}");
      await expect.poll(() => read("file-pane-status-strip-file")).toBe("");
      await expect.poll(() => read("files-offline-notice")).toBe("");
    });

    await test.step("the Changes list opens the sheet with the change of the file", async () => {
      await press("file-peek-close");
      await press("files-tab-changes");
      await press("files-change-row-src/app.rs");
      await expect.poll(() => read("changes-sheet-list")).toContain("app.rs");
      await expect
        .poll(() => read("changes-sheet-diff-src/app.rs"))
        .toContain("fn live_again() {}");
      await client.windowScreenshot({ path: test.info().outputPath("changes.png") });
    });
  } finally {
    await cleanUp(
      () => app?.close(),
      () => core?.stop(),
      () => rmSync(temp, { recursive: true, force: true }),
    );
  }
});
