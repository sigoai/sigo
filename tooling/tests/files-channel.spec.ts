import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import {
  terminalDirectorySchema,
  type TerminalReference,
} from "../../contexts/terminals/src/contract.ts";
import { layoutRpc, startCore } from "./core-fixture.ts";
import { createDevice, openTestChannel } from "./environment-client.ts";
import {
  openLoopbackFilesChannel,
  openRelayFilesChannel,
  type TestFilesChannel,
} from "./files-channel.ts";
import { createFilesRepoFixture, type FilesRepoFixture } from "./files-repo-fixture.ts";
import { runDevices, runDevicesAsync } from "./host-daemon-fixture.ts";
import { startLinkedEnvironment } from "./linked-environment.ts";
import { localOwnerFetch, startLocalEnvironment } from "./local-environment.ts";
import { isProtoTestBackend, openProtoUnixFilesChannel } from "./proto-backend/index.ts";

// Files channel protocol matrix (local Unix socket and Relay x identities, ADR-0038, SIGO-420).
// Loopback WebSocket and browser Files rail E2E were retired in ADR-0087 §6/§8.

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
        terminalId: terminal.terminalId,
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
  test("local daemon channel: local owner succeeds and enforces outside_root security boundaries", async () => {
    const root = mkdtempSync("/tmp/sf-pt-");
    const stateDirectory = join(root, "state");
    const fixture = createFilesRepoFixture();
    const core = await startCore(join(root, "c"), "files-port", undefined, {
      probeCwd: fixture.nonRepoDir,
      extraTerminals: [
        { name: "repo-term", cwd: fixture.nestedDir },
        { name: "plain-term", cwd: fixture.nonRepoDir },
      ],
    });
    const env = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    try {
      const owner = await env.owner();

      // Invalid cookie rejected immediately.
      const rejected = await openLoopbackFilesChannel(env.origin, "sigo_local=invalid");
      expect(rejected.status).not.toBe(200);

      const repoRef = await findTerminalReference(() => owner("/api/terminals"), "repo-term");
      const nonRepoRef = await findTerminalReference(() => owner("/api/terminals"), "plain-term");

      const opened = isProtoTestBackend()
        ? await openProtoUnixFilesChannel(stateDirectory)
        : await openLoopbackFilesChannel(env.origin, owner.cookie);
      expect(opened.status).toBe(200);
      if (!opened.channel) throw new Error("Expected open local Files channel.");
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

  test("Relay Files requires device trust and closes immediately on revocation", async ({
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

      const untrusted = await openTestChannel(linked.target, await createDevice());
      try {
        expect(untrusted.status.status).toBe("untrusted");
        const denied = await openRelayFilesChannel(linked.target, null, untrusted.session);
        expect(denied.status).toBe(401);
      } finally {
        untrusted.session.close();
      }

      // Look up terminal references via local owner on Host daemon.
      const origin = await linked.hostDaemon.origin;
      const owner = await localOwnerFetch(join(root, "state"), origin);
      const fetchDir = () => owner("/api/terminals");
      const repoRef = await findTerminalReference(fetchDir, "repo-term");
      const nonRepoRef = await findTerminalReference(fetchDir, "plain-term");

      // A Trusted device can open Files on its authenticated Secure channel.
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

        // Revoking the device closes the multiplexed session, including its open Files stream.
        const listed = runDevices(linked.env);
        expect(listed.code, listed.output).toBe(0);
        const [deviceMatch] = [...listed.output.matchAll(/^\s*([0-9a-f]{12})\s/gm)];
        if (!deviceMatch?.[1])
          throw new Error(`Expected trusted device in output: ${listed.output}`);

        const revoked = await runDevicesAsync(linked.env, "revoke", deviceMatch[1]);
        expect(revoked.code, revoked.output).toBe(0);
        await expect(opened.channel.ended).resolves.toBe("closed");
        await session.closed;

        const afterRevoke = await openTestChannel(linked.target, trusted);
        try {
          expect(afterRevoke.status.status).toBe("revoked");
          await afterRevoke.session.closed;
        } finally {
          afterRevoke.session.close();
        }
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
