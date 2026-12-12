import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { startHostDaemon } from "../../apps/host-daemon/src/daemon.ts";
import { issueLocalOwnerToken, readLocalCredential } from "../../contexts/access/src/server.ts";
import {
  terminalDirectorySchema,
  type TerminalReference,
} from "../../contexts/terminals/src/contract.ts";
import { layoutRpc, startCore } from "./core-fixture.ts";
import { createDevice, proveDevice } from "./environment-client.ts";
import {
  openLoopbackFilesChannel,
  openPortFilesChannel,
  openRelayFilesChannel,
  type TestFilesChannel,
} from "./files-channel.ts";
import { createFilesRepoFixture, type FilesRepoFixture } from "./files-repo-fixture.ts";
import { runDevices, runDevicesAsync } from "./host-daemon-fixture.ts";
import { startLinkedEnvironment } from "./linked-environment.ts";
import { startLocalEnvironment } from "./local-environment.ts";

// Files channel protocol matrix (loopback, Desktop MessagePort, Relay x identities) and
// Files rail browser E2E (root following focused pane, per-root state, pin) (ADR-0038, SIGO-420).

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

async function assertFixtureTreeContract(
  channel: TestFilesChannel,
  repoRef: TerminalReference,
  nonRepoRef: TerminalReference,
  fixture: FilesRepoFixture,
): Promise<void> {
  // 1. Nested cwd inside Git repo resolves to Git top-level with opaque handle.
  const repoRoot = await channel.client.openRoot(repoRef);
  expect(repoRoot.kind).toBe("git");
  expect(repoRoot.branch).toBe("main");
  expect(repoRoot.name).toBe("repo");
  expect(repoRoot.handle).not.toContain("/");
  expect(repoRoot.handle).not.toContain(fixture.repoDir);

  // 2. Root dir listing compacts single-child folder chains, marks ignored dirs/files, excludes .git, and keeps .env.
  const rootList = await channel.client.listDir(repoRoot.handle, "");
  expect(rootList.truncated).toBe(false);
  expect(rootList.entries.some((entry) => entry.name === ".git")).toBe(false);
  expect(rootList.entries).toContainEqual({
    name: "apps/web/src",
    path: "apps/web/src",
    kind: "dir",
    chain: ["apps", "web", "src"],
  });
  expect(rootList.entries).toContainEqual({
    name: "packages/deep/nested/chain",
    path: "packages/deep/nested/chain",
    kind: "dir",
    chain: ["packages", "deep", "nested", "chain"],
  });
  // 12-level chain under deepchain caps at 10 levels (deepchain + l01..l09).
  const firstTen = fixture.paths.deepChainSegments.slice(0, 10);
  expect(rootList.entries).toContainEqual({
    name: firstTen.join("/"),
    path: firstTen.join("/"),
    kind: "dir",
    chain: firstTen,
  });
  expect(rootList.entries.find((entry) => entry.path === "ignored-dir")?.ignored).toBe(true);
  expect(rootList.entries.find((entry) => entry.path === "runtime.log")?.ignored).toBe(true);
  expect(rootList.entries.find((entry) => entry.path === ".env")).toEqual({
    name: ".env",
    path: ".env",
    kind: "file",
  });

  // 3. Symlinks are listed as symlinks; realpath escaping root is rejected with outside_root.
  const linksList = await channel.client.listDir(repoRoot.handle, "links");
  expect(linksList.entries.find((entry) => entry.path === "links/to-readme")?.kind).toBe("symlink");
  expect(linksList.entries.find((entry) => entry.path === "links/to-outside")?.kind).toBe(
    "symlink",
  );
  expect(linksList.entries.find((entry) => entry.path === "links/outside-dir")?.kind).toBe(
    "symlink",
  );

  await expect(channel.client.listDir(repoRoot.handle, "links/outside-dir")).rejects.toMatchObject({
    code: "outside_root",
  });

  // 4. Spaces and CJK filenames work cleanly.
  const cjkList = await channel.client.listDir(repoRoot.handle, "notes with spaces");
  expect(cjkList.entries).toEqual([
    { name: "中文笔记.md", path: "notes with spaces/中文笔记.md", kind: "file" },
  ]);

  // 5. Path traversal, absolute paths, and control characters fail closed with `invalid_path`.
  for (const badPath of ["../outside", "/etc", "a\0b", "a\nb"]) {
    await expect(channel.client.listDir(repoRoot.handle, badPath)).rejects.toMatchObject({
      code: "invalid_path",
    });
  }

  // 6. Non-repo terminal falls back to cwd.
  const plainRoot = await channel.client.openRoot(nonRepoRef);
  expect(plainRoot.kind).toBe("directory");
  expect(plainRoot.branch).toBeNull();
  const plainList = await channel.client.listDir(plainRoot.handle, "");
  expect(plainList.entries).toEqual([{ name: "plain.txt", path: "plain.txt", kind: "file" }]);
}

test.describe("Files channel protocol matrix (transport x identity)", () => {
  test("loopback WebSocket: local owner succeeds; missing cookie, wrong origin, and wrong subprotocol are rejected", async () => {
    const root = mkdtempSync("/tmp/sf-lb-");
    const fixture = createFilesRepoFixture();
    const core = await startCore(join(root, "c"), "files-loopback", undefined, {
      probeCwd: fixture.nonRepoDir,
      extraTerminals: [
        { name: "repo-term", cwd: fixture.nestedDir },
        { name: "plain-term", cwd: fixture.nonRepoDir },
      ],
    });
    const env = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    try {
      const owner = await env.owner();
      const repoRef = await findTerminalReference(() => owner("/api/terminals"), "repo-term");
      const nonRepoRef = await findTerminalReference(() => owner("/api/terminals"), "plain-term");

      // Unauthorized identities are rejected.
      const noCookie = await openLoopbackFilesChannel(env.origin, undefined);
      expect(noCookie.status).not.toBe(200);
      const wrongOrigin = await openLoopbackFilesChannel(env.origin, owner.cookie, {
        originHeader: "http://evil.example",
      });
      expect(wrongOrigin.status).not.toBe(200);
      const wrongProto = await openLoopbackFilesChannel(env.origin, owner.cookie, {
        protocol: "sigo.wrong.v1",
      });
      expect(wrongProto.status).not.toBe(200);

      // Local owner succeeds across the full fixture contract.
      const opened = await openLoopbackFilesChannel(env.origin, owner.cookie);
      expect(opened.status).toBe(200);
      if (!opened.channel) throw new Error("Expected open loopback Files channel.");
      try {
        await assertFixtureTreeContract(opened.channel, repoRef, nonRepoRef, fixture);

        // Security boundary (SIGO-417 review): root.open_file rejects arbitrary absolute paths
        // outside authorized terminal roots and active LayoutSnapshot file panes.
        const outsideDir = mkdtempSync("/tmp/sf-outside-");
        const pinnedOutsideFile = join(outsideDir, "pinned.md");
        const siblingOutsideFile = join(outsideDir, "sibling.txt");
        writeFileSync(pinnedOutsideFile, "# Pinned standalone file\n", "utf8");
        writeFileSync(siblingOutsideFile, "must not be readable\n", "utf8");
        try {
          await expect(
            opened.channel.client.openRootForFile?.({
              environmentId: repoRef.environmentId,
              coreId: repoRef.coreId,
              path: "/etc/passwd",
            }),
          ).rejects.toMatchObject({ code: "outside_root" });
          await expect(
            opened.channel.client.openRootForFile?.({
              environmentId: repoRef.environmentId,
              coreId: repoRef.coreId,
              path: pinnedOutsideFile,
            }),
          ).rejects.toMatchObject({ code: "outside_root" });

          // Once pinned in herdr-app LayoutSnapshot, reading that file succeeds while dirname listing stays blocked.
          const currentDoc = (await layoutRpc(core.socketPath, "doc.get")).result as {
            version: number;
          };
          await layoutRpc(core.socketPath, "doc.set", {
            version: currentDoc.version,
            value: {
              spaces: [
                {
                  id: "s-sec",
                  name: "sec",
                  tabs: [
                    {
                      id: "t-sec",
                      name: "Main",
                      root: {
                        id: "p-file",
                        type: "block",
                        content: { file: { path: pinnedOutsideFile } },
                      },
                    },
                  ],
                },
              ],
            },
          });

          const scoped = await opened.channel.client.openRootForFile?.({
            environmentId: repoRef.environmentId,
            coreId: repoRef.coreId,
            path: pinnedOutsideFile,
          });
          expect(scoped?.relativePath).toBe("pinned.md");
          const readPinned = await opened.channel.client.readFile(
            scoped!.root.handle,
            scoped!.relativePath,
          );
          expect(Buffer.from(readPinned.bytes).toString("utf8")).toBe("# Pinned standalone file\n");
          await expect(
            opened.channel.client.listDir(scoped!.root.handle, ""),
          ).rejects.toMatchObject({ code: "outside_root" });
          await expect(
            opened.channel.client.readFile(scoped!.root.handle, "sibling.txt"),
          ).rejects.toMatchObject({ code: "outside_root" });
        } finally {
          rmSync(outsideDir, { recursive: true, force: true });
        }
      } finally {
        opened.channel.close();
      }
    } finally {
      await env.dispose();
      await core.stop();
      fixture.cleanup();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("Desktop MessagePort: local owner succeeds over openLocalFiles; invalid cookie is rejected", async () => {
    const root = mkdtempSync("/tmp/sf-pt-");
    const stateDirectory = join(root, "state");
    const fixture = createFilesRepoFixture();
    const core = await startCore(join(root, "c"), "files-port", undefined, {
      extraTerminals: [
        { name: "repo-term", cwd: fixture.nestedDir },
        { name: "plain-term", cwd: fixture.nonRepoDir },
      ],
    });
    const started = await startHostDaemon({
      host: "desktop",
      stateDirectory,
      port: 0,
      coreSockets: [core.socketPath],
    });
    if (started.kind !== "started") throw new Error("Failed to start in-process Host daemon.");
    const { hostDaemon } = started;
    try {
      const origin = `http://127.0.0.1:${hostDaemon.port}`;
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

      // Invalid cookie rejected immediately.
      const rejected = openPortFilesChannel(hostDaemon, "sigo_local=invalid");
      expect(rejected.status).toBe(403);

      const repoRef = await findTerminalReference(
        () =>
          fetch(new URL("/api/terminals", origin), {
            method: "POST",
            headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json" },
            body: "{}",
          }),
        "repo-term",
      );
      const nonRepoRef = await findTerminalReference(
        () =>
          fetch(new URL("/api/terminals", origin), {
            method: "POST",
            headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json" },
            body: "{}",
          }),
        "plain-term",
      );

      const opened = openPortFilesChannel(hostDaemon, cookie);
      expect(opened.status).toBe(200);
      if (!opened.channel) throw new Error("Expected open MessagePort Files channel.");
      try {
        await assertFixtureTreeContract(opened.channel, repoRef, nonRepoRef, fixture);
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

  test("Relay streaming tunnel: trusted observe device succeeds, untrusted/wrong-purpose rejected, revocation closes open channel immediately", async ({
    browser,
  }) => {
    const root = mkdtempSync("/tmp/sf-rl-");
    const fixture = createFilesRepoFixture();
    const core = await startCore(join(root, "c"), "files-relay", undefined, {
      extraTerminals: [
        { name: "repo-term", cwd: fixture.nestedDir },
        { name: "plain-term", cwd: fixture.nonRepoDir },
      ],
    });
    const linked = await startLinkedEnvironment({
      browser,
      root,
      coreSocket: core.socketPath,
    });
    try {
      const trusted = await createDevice();
      const session = await linked.trust(trusted, { name: "Test Phone", kind: "phone" });

      // Untrusted / no-session caller is rejected (Relay bridge maps refused local WS upgrade to 502).
      const noSession = await openRelayFilesChannel(linked.target, null, null, {});
      expect(noSession.status).toBe(502);

      // Wrong proof purpose ("directory" instead of "observe") is rejected.
      const wrongProof = await proveDevice(linked.target, trusted, "directory", session);
      const wrongPurpose = await openRelayFilesChannel(linked.target, null, session, wrongProof);
      expect(wrongPurpose.status).toBe(502);

      // Look up terminal references via local owner on Host daemon.
      const origin = await linked.hostDaemon.origin;
      const credential = readLocalCredential(join(root, "state"));
      if (!credential) throw new Error("Missing local credential.");
      const redeemed = await fetch(new URL("/api/local/session", origin), {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ token: issueLocalOwnerToken(credential) }),
      });
      const cookie = redeemed.headers.getSetCookie()[0]?.split(";")[0];
      if (!cookie) throw new Error("Missing local owner cookie.");
      const fetchDir = () =>
        fetch(new URL("/api/terminals", origin), {
          method: "POST",
          headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json" },
          body: "{}",
        });
      const repoRef = await findTerminalReference(fetchDir, "repo-term");
      const nonRepoRef = await findTerminalReference(fetchDir, "plain-term");

      // Trusted observe device succeeds over Relay streaming tunnel.
      const opened = await openRelayFilesChannel(linked.target, trusted, session);
      expect(opened.status).toBe(200);
      if (!opened.channel) throw new Error("Expected open Relay Files channel.");
      try {
        await assertFixtureTreeContract(opened.channel, repoRef, nonRepoRef, fixture);

        // Regression test (SIGO-417 review): downstream Files frames > 65,519 bytes (64 KiB file.read.chunk
        // frames for > 128 KiB text and > 100 KiB PNG images) must reassemble losslessly over Relay without
        // truncation or `protocol_error`.
        const repoRoot = await opened.channel.client.openRoot(repoRef);
        const largeTextContent =
          Array.from(
            { length: 2400 },
            (_, i) => `line-${String(i + 1).padStart(4, "0")}: ${"abcdefghij".repeat(6)}`,
          ).join("\n") + "\n";
        expect(Buffer.byteLength(largeTextContent, "utf8")).toBeGreaterThan(128 * 1024);
        writeFileSync(join(fixture.repoDir, "large-relay-sample.txt"), largeTextContent, "utf8");

        // Build a valid > 100 KiB PNG (signature + IHDR + tEXt/IDAT-like payload) so magic-byte classification
        // recognizes image/png and streams all binary chunks over Relay.
        const validPngPrefix = Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
          "base64",
        );
        const largePngBytes = Buffer.alloc(108 * 1024);
        validPngPrefix.copy(largePngBytes, 0);
        for (let i = validPngPrefix.length; i < largePngBytes.length; i += 1) {
          largePngBytes[i] = (i * 31 + 17) & 0xff;
        }
        writeFileSync(join(fixture.repoDir, "large-relay-image.png"), largePngBytes);

        const textReply = await opened.channel.client.readFile(
          repoRoot.handle,
          "large-relay-sample.txt",
        );
        expect(textReply.meta.kind).toBe("text");
        expect(textReply.partial).toBe(false);
        expect(Buffer.from(textReply.bytes).toString("utf8")).toBe(largeTextContent);

        const pngReply = await opened.channel.client.readFile(
          repoRoot.handle,
          "large-relay-image.png",
        );
        expect(pngReply.meta.kind).toBe("image");
        expect(pngReply.meta.mime).toBe("image/png");
        expect(pngReply.partial).toBe(false);
        expect(Buffer.compare(Buffer.from(pngReply.bytes), largePngBytes)).toBe(0);
        expect(opened.channel.client.getState().endReason).toBeUndefined();

        // Revoking the device immediately terminates the active Files channel with access_revoked.
        const listed = runDevices(linked.env);
        expect(listed.code, listed.output).toBe(0);
        const [deviceMatch] = [...listed.output.matchAll(/^\s*([0-9a-f]{12})\s/gm)];
        if (!deviceMatch?.[1])
          throw new Error(`Expected trusted device in output: ${listed.output}`);

        const revoked = await runDevicesAsync(linked.env, "revoke", deviceMatch[1]);
        expect(revoked.code, revoked.output).toBe(0);
        const endReason = await opened.channel.ended;
        expect(endReason).toBe("access_revoked");

        // Re-opening after revocation is rejected.
        const afterRevoke = await openRelayFilesChannel(linked.target, null, session, {});
        expect(afterRevoke.status).toBe(502);
      } finally {
        opened.channel.close();
      }
    } finally {
      await linked.dispose();
      await core.stop();
      fixture.cleanup();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

test.describe("Files rail browser E2E", () => {
  test("follows focused pane across roots, preserves per-root expansion and selection, and respects pin", async ({
    page,
  }) => {
    const root = mkdtempSync("/tmp/sf-ui-");
    const fixtureA = createFilesRepoFixture("sigo-files-repo-a-");
    const fixtureB = createFilesRepoFixture("sigo-files-repo-b-");
    const core = await startCore(join(root, "c"), "files-ui", undefined, {
      extraTerminals: [
        { name: "pane-a", cwd: fixtureA.nestedDir },
        { name: "pane-b", cwd: fixtureB.nonRepoDir },
      ],
    });
    const env = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    try {
      const owner = await env.owner();
      const refA = await findTerminalReference(() => owner("/api/terminals"), "pane-a");
      const refB = await findTerminalReference(() => owner("/api/terminals"), "pane-b");

      // Seed a split layout with pane-a (Git repo) on the left and pane-b (plain folder) on the right.
      const currentDoc = (await layoutRpc(core.socketPath, "doc.get")).result as {
        version: number;
      };
      const layoutDoc = {
        spaces: [
          {
            id: "space-files",
            name: "Files Demo",
            folder: fixtureA.repoDir,
            tabs: [
              {
                id: "tab-files",
                name: "Main",
                root: {
                  type: "row",
                  id: "tab-files",
                  children: [
                    { id: "pane-left", type: "block", content: { terminal: refA.address } },
                    { id: "pane-right", type: "block", content: { terminal: refB.address } },
                  ],
                },
              },
            ],
          },
        ],
      };
      expect(
        (
          await layoutRpc(core.socketPath, "doc.set", {
            version: currentDoc.version,
            value: layoutDoc,
          })
        ).result,
      ).toEqual({ version: currentDoc.version + 1 });

      await env.signIn(page);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(env.href);

      const leftPane = page.locator('[data-layout-pane="pane-left"]');
      const rightPane = page.locator('[data-layout-pane="pane-right"]');
      await expect(leftPane).toBeVisible({ timeout: 15_000 });
      await expect(rightPane).toBeVisible({ timeout: 15_000 });

      // Focus left pane and open the Files rail via the tab-bar toggle button.
      await leftPane.click();
      const showFilesBtn = page.getByRole("button", { name: "Show files" });
      await expect(showFilesBtn).toBeVisible();
      await showFilesBtn.click();

      const filesRail = page.getByRole("complementary", { name: "Files" });
      await expect(filesRail).toBeVisible();
      await expect(filesRail.locator('[data-slot="files-root-row"]')).toContainText("repo");
      await expect(filesRail.locator('[data-slot="files-root-row"]')).toContainText("main");

      // Expand compacted folder `apps/web/src` and select `index.ts` in repo A.
      const appsWebSrc = filesRail.getByRole("treeitem", { name: "apps/web/src" });
      await expect(appsWebSrc).toBeVisible();
      await appsWebSrc.click();
      const indexFile = filesRail.getByRole("treeitem", { name: "index.ts" });
      await expect(indexFile).toBeVisible();
      await indexFile.click();
      await expect(indexFile).toHaveAttribute("aria-selected", "true");
      // Close the File Peek overlay (which covers the pane grid at 1440x900 per Decision 0081) before clicking the right pane.
      await page.keyboard.press("Escape");

      // Focus right pane (plain-folder) -> Files rail switches root automatically.
      await rightPane.click();
      await expect(filesRail.locator('[data-slot="files-root-row"]')).toContainText("plain-folder");
      await expect(filesRail.getByRole("treeitem", { name: "plain.txt" })).toBeVisible();

      // Focus left pane again -> repo A's expansion and selection are preserved!
      await leftPane.click();
      await expect(filesRail.locator('[data-slot="files-root-row"]')).toContainText("repo");
      await expect(filesRail.getByRole("treeitem", { name: "apps/web/src" })).toHaveAttribute(
        "aria-expanded",
        "true",
      );
      await expect(filesRail.getByRole("treeitem", { name: "index.ts" })).toHaveAttribute(
        "aria-selected",
        "true",
      );

      // Pin repo A -> focusing right pane keeps Files rail on repo A.
      const pinBtn = filesRail.getByRole("button", { name: "Keep this folder" });
      await pinBtn.click();
      await expect(pinBtn).toHaveAttribute("aria-pressed", "true");
      await rightPane.click();
      await expect(filesRail.locator('[data-slot="files-root-row"]')).toContainText("repo");
      await expect(filesRail.getByRole("treeitem", { name: "index.ts" })).toBeVisible();

      // Unpin -> Files rail snaps back to the currently focused right pane (plain-folder).
      await pinBtn.click();
      await expect(pinBtn).toHaveAttribute("aria-pressed", "false");
      await expect(filesRail.locator('[data-slot="files-root-row"]')).toContainText("plain-folder");
      await expect(filesRail.getByRole("treeitem", { name: "plain.txt" })).toBeVisible();

      // Hide files via persistent right anchor -> rail hibernates hidden and toggle flips back to Show files.
      await page.getByRole("button", { name: "Hide files" }).click();
      await expect(filesRail).toBeHidden();
      await expect(page.getByRole("button", { name: "Show files" })).toBeVisible();
    } finally {
      await env.dispose();
      await core.stop();
      fixtureA.cleanup();
      fixtureB.cleanup();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
