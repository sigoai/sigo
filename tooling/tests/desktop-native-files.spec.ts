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

// Files entry points against a real isolated core and Host daemon (`DU-013`, SIGO-1220). The Files
// rail stays closed until the test opens it, so every target must come from the pane itself.

const hc = process.env.SIGO_TEST_HC;

const elementTextSchema = z.object({ text: z.string().nullable() });
const filesSchema = z.object({
  rail: z.object({ rootPath: z.string(), error: z.string().nullable() }),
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

test("Files entry points read the pane's own core without the rail @desktop-native", async () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64" || !hc,
    "Requires Apple Silicon macOS Native Desktop and isolated real herdr-core.",
  );
  test.setTimeout(120_000);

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
      await press("desk-titlebar-files-toggle");
      await expect.poll(() => read("files-tree-list")).toContain("src");
      await press("files-tree-row-src");
      await press("files-tree-row-src/app.rs");
      await expect.poll(() => read("file-peek-code")).toContain("fn edited_in_worktree() {}");
      const { rail, peek } = await files();
      expect(rail).toEqual({ rootPath: repo, error: null });
      expect(peek).toMatchObject({ source: "rail", path: "src/app.rs", kind: "text" });
      await client.windowScreenshot({ path: test.info().outputPath("files.png") });
    });
  } finally {
    await cleanUp(
      () => app?.close(),
      () => core?.stop(),
      () => rmSync(temp, { recursive: true, force: true }),
    );
  }
});
