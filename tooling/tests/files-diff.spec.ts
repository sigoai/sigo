import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { startHostDaemon } from "../../apps/host-daemon/src/daemon.ts";
import { issueLocalOwnerToken, readLocalCredential } from "../../contexts/access/src/server.ts";
import {
  createReadOnlyGitRunner,
  type ReadOnlyGitResult,
  type ReadOnlyGitRunner,
} from "../../contexts/environment/src/server.ts";
import {
  terminalDirectorySchema,
  type TerminalReference,
} from "../../contexts/terminals/src/contract.ts";
import { layoutRpc, startCore, type FixtureMachineOption } from "./core-fixture.ts";
import { createDevice } from "./environment-client.ts";
import { openLoopbackFilesChannel, openRelayFilesChannel } from "./files-channel.ts";
import { createFilesRepoFixture } from "./files-repo-fixture.ts";
import { startLinkedEnvironment } from "./linked-environment.ts";
import { startLocalEnvironment } from "./local-environment.ts";

// Files Diff view relative to HEAD protocol & browser E2E suite (ADR-0038, ADR-0039, Decision 0081, SIGO-428):
// 1. Protocol coverage (loopback + hardened git runner): modified, staged added, deleted, untracked,
//    binary (modified & untracked), >512 KiB oversized (modified & untracked), unchanged, and path safety.
// 2. Relay encrypted streaming tunnel parity for `file.diff`.
// 3. Remote machine (`MachineWorktreeSource`) `file.diff` coverage.
// 4. Browser Peek UI E2E (runs against protocol fixture AND real isolated `herdr-core` with SIGO_TEST_HC):
//    File | Diff toggle, +N −M header counts, Shiki --syntax-* highlighting on diff lines,
//    defaulting to Diff when opened from "Changed files only", deleted-file diff, oversized suppression,
//    and FilePeekWide 821px geometry in Diff mode.

async function findTerminalReference(
  fetchDirectory: () => Promise<Response>,
  terminalName: string,
): Promise<TerminalReference> {
  const response = await fetchDirectory();
  expect(response.status).toBe(200);
  const directory = terminalDirectorySchema.parse(await response.json());
  for (const core of directory.cores) {
    const terminal = core.terminals.find(
      (item) => item.name === terminalName || item.title === terminalName,
    );
    if (terminal) {
      return {
        environmentId: directory.environmentId,
        coreId: core.coreId,
        address: terminal.address,
      };
    }
  }
  throw new Error(`Terminal "${terminalName}" not found in directory.`);
}

async function redeemLocalOwnerCookie(origin: string, stateDirectory: string): Promise<string> {
  const credential = readLocalCredential(stateDirectory);
  if (!credential) throw new Error("Missing local credential.");
  const redeemed = await fetch(new URL("/api/local/session", origin), {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ token: issueLocalOwnerToken(credential) }),
  });
  expect(redeemed.status).toBe(200);
  const cookie = redeemed.headers.getSetCookie()[0]?.split(";")[0];
  if (!cookie) throw new Error("Missing local owner cookie.");
  return cookie;
}

function createFixtureMachineHandlers(): Pick<FixtureMachineOption, "exec" | "readFile"> {
  return {
    exec({ argv, cwd, input }) {
      const [program, ...args] = argv;
      if (!program) {
        return { code: 1, stdout: "", stderr: "missing argv" };
      }
      try {
        const stdout = execFileSync(program, args, {
          cwd: cwd ?? undefined,
          input,
          stdio: ["pipe", "pipe", "pipe"],
          maxBuffer: 8 * 1024 * 1024,
        });
        return { code: 0, stdout, stderr: "" };
      } catch (error) {
        const failed = error as {
          status?: number | null;
          stdout?: Buffer;
          stderr?: Buffer;
        };
        return {
          code: typeof failed.status === "number" ? failed.status : 1,
          stdout: failed.stdout ?? Buffer.alloc(0),
          stderr: failed.stderr ?? Buffer.alloc(0),
        };
      }
    },
    readFile({ path, offset, limit }) {
      let raw: Buffer;
      try {
        raw = readFileSync(path);
      } catch {
        return { errorKind: "not_found", message: `no file ${path}` };
      }
      if (raw.includes(0)) {
        return { errorKind: "not_text", message: "File is binary" };
      }
      const text = raw.toString("utf8");
      if (text.length === 0) {
        return { text: "", first: 1, last: 0, lines: 0 };
      }
      const rawLines = text.match(/[^\n]*\n|[^\n]+/g) ?? [];
      const total = rawLines.length;
      const first = Math.max(1, offset ?? 1);
      const count = limit ?? total;
      const startIndex = first - 1;
      const sliced = rawLines.slice(startIndex, startIndex + count);
      return {
        text: sliced.join(""),
        first,
        last: sliced.length > 0 ? startIndex + sliced.length : first - 1,
        lines: total,
      };
    },
  };
}

async function seedSinglePaneLayout(
  coreSocketPath: string,
  folder: string,
  terminalAddress: string,
): Promise<void> {
  const currentDoc = (await layoutRpc(coreSocketPath, "doc.get")).result as {
    version: number;
  };
  const layoutDoc = {
    spaces: [
      {
        id: "space-diff",
        name: "Diff Demo",
        folder,
        tabs: [
          {
            id: "tab-diff",
            name: "Main",
            root: {
              type: "row",
              id: "tab-diff",
              children: [
                { id: "pane-main", type: "block", content: { terminal: terminalAddress } },
              ],
            },
          },
        ],
      },
    ],
  };
  expect(
    (
      await layoutRpc(coreSocketPath, "doc.set", {
        version: currentDoc.version,
        value: layoutDoc,
      })
    ).result,
  ).toEqual({ version: currentDoc.version + 1 });
}

test.describe("file.diff protocol contract (SIGO-428)", () => {
  test("covers modified, added, deleted, untracked, binary, and >512 KiB files with hardened git diff args", async () => {
    const root = mkdtempSync("/tmp/sf-diff-");
    const stateDirectory = join(root, "state");
    const fixture = createFilesRepoFixture("sigo-diff-proto-");

    // Mutate tracked binary and tracked >512 KiB files, plus add untracked binary file.
    writeFileSync(
      join(fixture.repoDir, fixture.paths.binary),
      Buffer.from([0x00, 0x01, 0x02, 0x7f, 0x99, 0xaa, 0xbb]),
    );
    writeFileSync(
      join(fixture.repoDir, "assets", "untracked.bin"),
      Buffer.from([0x89, 0x50, 0x00, 0xde, 0xad]),
    );
    const oversizedExisting = readFileSync(join(fixture.repoDir, fixture.paths.oversized), "utf8");
    writeFileSync(
      join(fixture.repoDir, fixture.paths.oversized),
      `${oversizedExisting}appended line on oversized file\n`,
    );

    const baseGit = createReadOnlyGitRunner();
    const observedGitArgs: (readonly string[])[] = [];
    const spyingGit: ReadOnlyGitRunner = {
      async run(args, cwd, options): Promise<ReadOnlyGitResult> {
        observedGitArgs.push(args);
        return baseGit.run(args, cwd, options);
      },
    };

    const core = await startCore(join(root, "c"), "files-diff-proto", undefined, {
      extraTerminals: [{ name: "repo-term", cwd: fixture.nestedDir }],
    });
    const started = await startHostDaemon({
      host: "desktop",
      stateDirectory,
      port: 0,
      coreSockets: [core.socketPath],
      files: { gitRunner: spyingGit },
    });
    if (started.kind !== "started") throw new Error("Failed to start Host daemon.");
    const { hostDaemon } = started;

    try {
      const origin = `http://127.0.0.1:${hostDaemon.port}`;
      const cookie = await redeemLocalOwnerCookie(origin, stateDirectory);
      const repoRef = await findTerminalReference(
        () =>
          fetch(new URL("/api/terminals", origin), {
            method: "POST",
            headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json" },
            body: "{}",
          }),
        "repo-term",
      );

      const opened = await openLoopbackFilesChannel(origin, cookie);
      expect(opened.status).toBe(200);
      if (!opened.channel) throw new Error("Expected loopback Files channel.");

      try {
        const repoRoot = await opened.channel.client.openRoot(repoRef);

        // 1. Modified file
        const mod = await opened.channel.client.readDiff(repoRoot.handle, fixture.paths.readme);
        expect(mod.meta).toMatchObject({
          path: fixture.paths.readme,
          status: "modified",
          added: 1,
          removed: 0,
          binary: false,
          oversized: false,
        });
        expect(mod.hunks).toHaveLength(1);
        expect(
          mod.hunks[0]?.lines.some((l) => l.kind === "add" && l.text === "Modified line."),
        ).toBe(true);

        // Verify hardened git diff arguments.
        expect(
          observedGitArgs.some(
            (args) =>
              args.includes("diff") &&
              args.includes("--no-ext-diff") &&
              args.includes("--no-textconv") &&
              args.includes("--no-color") &&
              args.includes("-U3") &&
              args.includes("HEAD") &&
              args.includes(fixture.paths.readme),
          ),
        ).toBe(true);

        // 2. Staged added file
        const added = await opened.channel.client.readDiff(repoRoot.handle, fixture.paths.added);
        expect(added.meta).toMatchObject({
          status: "added",
          added: 1,
          removed: 0,
          binary: false,
          oversized: false,
        });
        expect(added.hunks[0]?.lines).toEqual([
          { kind: "add", oldLine: null, newLine: 1, text: "export const added = true;" },
        ]);

        // 3. Deleted tracked file
        const deleted = await opened.channel.client.readDiff(
          repoRoot.handle,
          fixture.paths.deleted,
        );
        expect(deleted.meta).toMatchObject({
          status: "deleted",
          added: 0,
          removed: 1,
          binary: false,
          oversized: false,
        });
        expect(deleted.hunks[0]?.lines).toEqual([
          { kind: "remove", oldLine: 1, newLine: null, text: "export const legacy = true;" },
        ]);

        // 4. Untracked text file synthesized on the server
        const untracked = await opened.channel.client.readDiff(
          repoRoot.handle,
          fixture.paths.untracked,
        );
        expect(untracked.meta).toMatchObject({
          status: "untracked",
          added: 1,
          removed: 0,
          untracked: true,
          binary: false,
          oversized: false,
        });
        expect(untracked.hunks).toEqual([
          {
            header: "@@ -0,0 +1,1 @@",
            oldStart: 0,
            oldLines: 0,
            newStart: 1,
            newLines: 1,
            lines: [
              { kind: "add", oldLine: null, newLine: 1, text: "export const untracked = true;" },
            ],
          },
        ]);

        // 5. Binary changes (both modified tracked binary and untracked binary)
        const binMod = await opened.channel.client.readDiff(repoRoot.handle, fixture.paths.binary);
        expect(binMod.meta).toMatchObject({ binary: true, oversized: false });
        expect(binMod.hunks).toEqual([]);

        const binUntracked = await opened.channel.client.readDiff(
          repoRoot.handle,
          "assets/untracked.bin",
        );
        expect(binUntracked.meta).toMatchObject({
          status: "untracked",
          binary: true,
          oversized: false,
        });
        expect(binUntracked.hunks).toEqual([]);

        // 6. Oversized > 512 KiB file returns oversized=true with zero hunks
        const oversized = await opened.channel.client.readDiff(
          repoRoot.handle,
          fixture.paths.oversized,
        );
        expect(oversized.meta).toMatchObject({
          status: "modified",
          oversized: true,
          binary: false,
        });
        expect(oversized.hunks).toEqual([]);

        // 7. Path escape fails closed
        await expect(
          opened.channel.client.readDiff(repoRoot.handle, fixture.paths.outsideFileSymlink),
        ).rejects.toMatchObject({ code: "outside_root" });
      } finally {
        opened.channel.close();
      }
    } finally {
      await hostDaemon.stop();
      await core.stop();
      fixture.cleanup();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("streams structured file.diff hunks over encrypted Relay tunnel", async ({ browser }) => {
    const root = mkdtempSync("/tmp/sf-diff-rl-");
    const fixture = createFilesRepoFixture("sigo-diff-relay-");

    const linkedRoot = join(root, "linked");
    const linkedCore = await startCore(join(root, "linked-core"), "files-diff-relay", undefined, {
      extraTerminals: [{ name: "repo-term", cwd: fixture.nestedDir }],
    });
    const linked = await startLinkedEnvironment({
      browser,
      root: linkedRoot,
      coreSocket: linkedCore.socketPath,
    });

    try {
      const trusted = await createDevice();
      const session = await linked.trust(trusted, { name: "Diff Relay Client", kind: "phone" });
      const linkedOrigin = await linked.hostDaemon.origin;
      const linkedCookie = await redeemLocalOwnerCookie(linkedOrigin, join(linkedRoot, "state"));
      const repoRef = await findTerminalReference(
        () =>
          fetch(new URL("/api/terminals", linkedOrigin), {
            method: "POST",
            headers: {
              Origin: linkedOrigin,
              Cookie: linkedCookie,
              "Content-Type": "application/json",
            },
            body: "{}",
          }),
        "repo-term",
      );
      const relayOpened = await openRelayFilesChannel(linked.target, trusted, session);
      expect(relayOpened.status).toBe(200);
      if (!relayOpened.channel) throw new Error("Expected open Relay Files channel.");
      try {
        const repoRoot = await relayOpened.channel.client.openRoot(repoRef);
        const mod = await relayOpened.channel.client.readDiff(
          repoRoot.handle,
          fixture.paths.readme,
        );
        expect(mod.meta).toMatchObject({ status: "modified", added: 1, removed: 0 });
        expect(mod.hunks).toHaveLength(1);
      } finally {
        relayOpened.channel.close();
      }
    } finally {
      await linked.dispose();
      await linkedCore.stop();
      fixture.cleanup();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("computes file.diff on remote machine roots via MachineWorktreeSource (fixture)", async () => {
    test.skip(
      Boolean(process.env.SIGO_TEST_HC),
      "Uses protocol fixture machines; runs in default fixture suite.",
    );
    const root = mkdtempSync("/tmp/sf-diff-rm-");
    const remoteFixture = createFilesRepoFixture("sigo-diff-remote-");

    const remoteCore = await startCore(join(root, "remote-core"), "files-diff-remote", undefined, {
      machines: [
        {
          id: "machine-diff-1",
          name: "dev-box",
          state: "connected",
          terminals: [{ address: "t1", name: "remote-term", cwd: remoteFixture.nestedDir }],
          ...createFixtureMachineHandlers(),
        },
      ],
    });
    const remoteEnv = await startLocalEnvironment({
      root: join(root, "remote-env"),
      coreSocket: remoteCore.socketPath,
    });

    try {
      const owner = await remoteEnv.owner();
      const remoteRef = await findTerminalReference(() => owner("/api/terminals"), "remote-term");
      const localChannel = await openLoopbackFilesChannel(remoteEnv.origin, owner.cookie);
      expect(localChannel.status).toBe(200);
      if (!localChannel.channel) throw new Error("Expected loopback Files channel.");
      try {
        const remoteRoot = await localChannel.channel.client.openRoot(remoteRef);
        expect(remoteRoot.isRemoteMachine).toBe(true);

        const mod = await localChannel.channel.client.readDiff(
          remoteRoot.handle,
          remoteFixture.paths.readme,
        );
        expect(mod.meta).toMatchObject({ status: "modified", added: 1, removed: 0 });
        expect(mod.hunks).toHaveLength(1);

        const untracked = await localChannel.channel.client.readDiff(
          remoteRoot.handle,
          remoteFixture.paths.untracked,
        );
        expect(untracked.meta).toMatchObject({ status: "untracked", added: 1, removed: 0 });
        expect(untracked.hunks).toHaveLength(1);
      } finally {
        localChannel.channel.close();
      }
    } finally {
      await remoteEnv.dispose();
      await remoteCore.stop();
      remoteFixture.cleanup();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

test.describe("FilePeek Diff UI E2E (SIGO-428)", () => {
  test("toggles File | Diff with +N −M header counts, Shiki diff syntax highlighting, Changed-files-only Diff default, and wide layout", async ({
    page,
  }) => {
    const root = mkdtempSync("/tmp/sf-diff-ui-");
    const fixture = createFilesRepoFixture("sigo-diff-ui-");

    // Modify a TypeScript file with both removals and additions, and modify the oversized file.
    writeFileSync(
      join(fixture.repoDir, "apps", "web", "src", "index.ts"),
      [
        "export const app = 'sigo-next';",
        "export const diffReady = true;",
        "// updated in working tree",
        "",
      ].join("\n"),
    );
    const oversizedExisting = readFileSync(join(fixture.repoDir, fixture.paths.oversized), "utf8");
    writeFileSync(
      join(fixture.repoDir, fixture.paths.oversized),
      `${oversizedExisting}oversized change line\n`,
    );

    const core = await startCore(join(root, "c"), "files-diff-ui", undefined, {
      extraTerminals: [{ name: "repo-term", cwd: fixture.nestedDir }],
    });
    const env = await startLocalEnvironment({ root, coreSocket: core.socketPath });

    try {
      const owner = await env.owner();
      const repoRef = await findTerminalReference(() => owner("/api/terminals"), "repo-term");
      await seedSinglePaneLayout(core.socketPath, fixture.repoDir, repoRef.address);

      await page.setViewportSize({ width: 1440, height: 900 });
      await env.signIn(page);
      await page.goto(env.href);

      // Focus the terminal pane and open the Files rail.
      const pane = page.locator('[data-layout-pane="pane-main"]');
      await expect(pane).toBeVisible();
      await pane.click();
      await page.getByRole("button", { name: "Show files" }).click();

      const filesRail = page.getByRole("complementary", { name: "Files" });
      await expect(filesRail.getByRole("treeitem", { name: /apps\/web\/src/ })).toBeVisible();

      // Expand apps/web/src and click modified index.ts from normal tree -> defaults to File tab with +3 −1 counts.
      await filesRail.getByRole("treeitem", { name: /apps\/web\/src/ }).click();
      await expect(filesRail.getByRole("treeitem", { name: /index\.ts/ })).toBeVisible();
      await filesRail.getByRole("treeitem", { name: /index\.ts/ }).click();

      const peek = page.locator('[data-slot="file-peek"]');
      await expect(peek).toBeVisible();
      await expect(peek.getByRole("heading", { name: "index.ts" })).toBeVisible();
      await expect(peek.getByRole("tab", { name: "File" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect(peek.getByRole("tab", { name: "Diff" })).toHaveAttribute(
        "aria-selected",
        "false",
      );
      const counts = peek.locator('[data-slot="file-peek-diff-counts"]');
      await expect(counts).toHaveText("+3−1");
      await expect(counts).toHaveAttribute("aria-label", "3 lines added, 1 removed");

      // Toggle to Diff -> renders hunk header, +/- signs, and Web Worker Shiki --syntax-* tokens on both added and removed lines.
      await peek.getByRole("tab", { name: "Diff" }).click();
      await expect(peek.getByRole("tab", { name: "Diff" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect(peek.locator('.file-peek-code-line[data-kind="hunk"]')).toHaveCount(1);
      await expect(peek.locator('.file-peek-code-line[data-kind="remove"]')).toHaveCount(1);
      await expect(peek.locator('.file-peek-code-line[data-kind="add"]')).toHaveCount(3);
      await expect(peek.locator('[data-slot="file-peek-code"]')).toHaveAttribute(
        "data-highlight-state",
        "ready",
        { timeout: 10_000 },
      );
      await expect(
        peek.locator('.file-peek-code-line[data-kind="remove"] .code-tok[data-syntax="keyword"]'),
      ).toHaveCount(2);
      await expect(
        peek.locator('.file-peek-code-line[data-kind="add"] .code-tok[data-syntax="comment"]'),
      ).toHaveCount(1);

      // Toggle back to File -> hides hunk header.
      await peek.getByRole("tab", { name: "File" }).click();
      await expect(peek.locator('.file-peek-code-line[data-kind="hunk"]')).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(peek).toHaveCount(0);

      // Changes tab -> opening a changed file defaults directly to Diff mode!
      await filesRail.getByRole("tab", { name: /^Changes/ }).click();
      const changes = filesRail.getByRole("list", { name: "Changed files" });
      await expect(changes.getByRole("button", { name: /^untracked\.ts/ })).toBeVisible();
      await changes.getByRole("button", { name: /^untracked\.ts/ }).click();

      await expect(peek).toBeVisible();
      await expect(peek.getByRole("tab", { name: "Diff" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect(peek.locator('[data-slot="file-peek-diff-counts"]')).toHaveText("+1−0");
      await expect(peek.locator('.file-peek-code-line[data-kind="add"]')).toHaveCount(1);

      // Deleted file in the Changes list opens directly in Diff showing removed line from HEAD.
      await changes.getByRole("button", { name: /^deleted\.ts/ }).click();
      await expect(peek.getByRole("heading", { name: "deleted.ts" })).toBeVisible();
      await expect(peek.locator('[data-slot="file-peek-diff-counts"]')).toHaveText("+0−1");
      await expect(peek.locator('.file-peek-code-line[data-kind="remove"]')).toHaveCount(1);

      // Oversized > 512 KiB modified file shows truncation notice and NO Diff tab.
      await changes.getByRole("button", { name: /^large\.txt/ }).click();
      await expect(peek.getByRole("heading", { name: "large.txt" })).toBeVisible();
      await expect(peek.locator('[data-slot="file-peek-strip"]')).toContainText("Large file.");
      await expect(peek.getByRole("tab", { name: "Diff" })).toHaveCount(0);

      // Wide viewport (1920x900) in Diff mode -> 821px Peek anchored to Files rail (FilePeekWide diff).
      await page.setViewportSize({ width: 1920, height: 900 });
      await changes.getByRole("button", { name: /^index\.ts/ }).click();
      await expect(peek.getByRole("tab", { name: "Diff" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect.poll(async () => Math.round((await peek.boundingBox())?.width ?? 0)).toBe(821);
    } finally {
      await env.dispose();
      await core.stop();
      fixture.cleanup();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
