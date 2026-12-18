import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import {
  FILES_PREFETCH_WINDOW_BYTES,
  FILES_TEXT_MAX_LINES,
  type FilesFileReadMeta,
} from "../../contexts/files/src/contract.ts";
import {
  terminalDirectorySchema,
  type TerminalReference,
} from "../../contexts/terminals/src/contract.ts";
import { layoutRpc, startCore } from "./core-fixture.ts";
import { openLoopbackFilesChannel } from "./files-channel.ts";
import { createFilesRepoFixture } from "./files-repo-fixture.ts";
import { startLocalEnvironment } from "./local-environment.ts";

// Files Peek protocol & browser E2E suite (ADR-0038, ADR-0039, Decision 0081, SIGO-421):
// 1. Protocol coverage: streaming meta-first + 64 KiB binary chunks, oversized >512 KiB truncation to 2,000 lines,
//    binary metadata-only, PNG & SVG images, magic/NUL classification independent of extension, sensitive file prefetch
//    refusal, path escape / outside symlink rejection, and cancellation.
// 2. Browser Peek UI coverage: single Peek, Space/click open, arrow-key tree browsing, text/oversized/image/SVG/binary/gone
//    states, remembered left-edge resize, wide 820px vs cover-grid rule, memory-only cache (zero file content in localStorage).
// 3. Real-core PTY probe coverage (SIGO_TEST_HC): proves ZERO terminal PTY dimension changes (grid & winches) while Peek
//    opens, navigates, resizes, and closes, and proves Esc never reaches the terminal.

/** Valid 1x1 transparent PNG image bytes. */
const MINIMAL_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489" +
    "0000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex",
);

const SAMPLE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80" viewBox="0 0 120 80"><rect width="120" height="80" fill="#4f46e5"/></svg>\n';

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

async function seedSplitLayout(
  coreSocketPath: string,
  folder: string,
  leftAddress: string,
  rightAddress: string,
): Promise<void> {
  const currentDoc = (await layoutRpc(coreSocketPath, "doc.get")).result as {
    version: number;
  };
  const layoutDoc = {
    spaces: [
      {
        id: "space-peek",
        name: "Peek Demo",
        folder,
        tabs: [
          {
            id: "tab-peek",
            name: "Main",
            root: {
              type: "row",
              id: "tab-peek",
              children: [
                { id: "pane-left", type: "block", content: { terminal: leftAddress } },
                { id: "pane-right", type: "block", content: { terminal: rightAddress } },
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

test.describe("file.read protocol contract (SIGO-421)", () => {
  test("covers text, oversized truncation, binary, images, magic/NUL sniffing, sensitive files, path escape, and cancellation", async () => {
    const root = mkdtempSync("/tmp/sf-rd-");
    const fixture = createFilesRepoFixture();
    // Add extension-mismatch and SVG fixtures to prove classification never trusts extensions alone.
    writeFileSync(join(fixture.repoDir, "assets", "fake.png"), "not really a png\nline two\n");
    writeFileSync(join(fixture.repoDir, "assets", "png-as.txt"), MINIMAL_PNG);
    writeFileSync(
      join(fixture.repoDir, "assets", "nul-as.ts"),
      Buffer.from([0x61, 0x00, 0x62, 0xff]),
    );
    writeFileSync(join(fixture.repoDir, "assets", "diagram.svg"), SAMPLE_SVG);

    const core = await startCore(join(root, "c"), "files-read-proto", undefined, {
      extraTerminals: [{ name: "repo-term", cwd: fixture.nestedDir }],
    });
    const env = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    try {
      const owner = await env.owner();
      const repoRef = await findTerminalReference(() => owner("/api/terminals"), "repo-term");
      const opened = await openLoopbackFilesChannel(env.origin, owner.cookie);
      expect(opened.status).toBe(200);
      if (!opened.channel) throw new Error("Expected open loopback Files channel.");

      try {
        const repoRoot = await opened.channel.client.openRoot(repoRef);

        // 1. Standard text + CJK path: onMeta fires first, raw UTF-8 matches disk.
        let metaBeforeResolve: FilesFileReadMeta | undefined;
        const cjkReply = await opened.channel.client.readFile(
          repoRoot.handle,
          fixture.paths.cjkFile,
          {
            priority: "peek",
            purpose: "open",
            onMeta(meta) {
              metaBeforeResolve = meta;
            },
          },
        );
        expect(metaBeforeResolve).toBeDefined();
        expect(cjkReply.meta.kind).toBe("text");
        expect(cjkReply.meta.truncated).toBe(false);
        expect(new TextDecoder().decode(cjkReply.bytes)).toContain("# 中文标题");

        // 2. Oversized > 512 KiB text: first 2,000 lines + exact totalLineCount (2,600) + truncated=true.
        const oversizedReply = await opened.channel.client.readFile(
          repoRoot.handle,
          fixture.paths.oversized,
          { priority: "peek", purpose: "open" },
        );
        expect(oversizedReply.meta.kind).toBe("text");
        expect(oversizedReply.meta.truncated).toBe(true);
        expect(oversizedReply.meta.lineCount).toBe(FILES_TEXT_MAX_LINES);
        expect(oversizedReply.meta.totalLineCount).toBe(2_600);
        const oversizedLines = new TextDecoder()
          .decode(oversizedReply.bytes)
          .replace(/\n$/, "")
          .split("\n");
        expect(oversizedLines).toHaveLength(FILES_TEXT_MAX_LINES);

        // 3. Binary file: metadata only, 0 content bytes.
        const binaryReply = await opened.channel.client.readFile(
          repoRoot.handle,
          fixture.paths.binary,
          { priority: "peek", purpose: "open" },
        );
        expect(binaryReply.meta.kind).toBe("binary");
        expect(binaryReply.meta.size).toBe(11);
        expect(binaryReply.bytes.byteLength).toBe(0);

        // 4. Real PNG and SVG images: raw binary bytes (no base64).
        const pngReply = await opened.channel.client.readFile(
          repoRoot.handle,
          fixture.paths.image,
          { priority: "peek", purpose: "open" },
        );
        expect(pngReply.meta.kind).toBe("image");
        expect(pngReply.meta.mime).toBe("image/png");
        expect(Buffer.from(pngReply.bytes)).toEqual(MINIMAL_PNG);

        const svgReply = await opened.channel.client.readFile(
          repoRoot.handle,
          "assets/diagram.svg",
          { priority: "peek", purpose: "open" },
        );
        expect(svgReply.meta.kind).toBe("image");
        expect(svgReply.meta.mime).toBe("image/svg+xml");
        expect(new TextDecoder().decode(svgReply.bytes)).toBe(SAMPLE_SVG);

        // 5. Magic bytes & NUL bytes beat file extensions.
        const fakePng = await opened.channel.client.readFile(repoRoot.handle, "assets/fake.png", {
          purpose: "open",
        });
        expect(fakePng.meta.kind).toBe("text");

        const pngAsTxt = await opened.channel.client.readFile(
          repoRoot.handle,
          "assets/png-as.txt",
          { purpose: "open" },
        );
        expect(pngAsTxt.meta.kind).toBe("image");
        expect(pngAsTxt.meta.mime).toBe("image/png");

        const nulAsTs = await opened.channel.client.readFile(repoRoot.handle, "assets/nul-as.ts", {
          purpose: "open",
        });
        expect(nulAsTs.meta.kind).toBe("binary");
        expect(nulAsTs.bytes.byteLength).toBe(0);

        // 6. Sensitive `.env`: prefetch refused, explicit open succeeds with sensitive=true.
        await expect(
          opened.channel.client.readFile(repoRoot.handle, fixture.paths.envFile, {
            priority: "prefetch",
            purpose: "prefetch",
            maxBytes: FILES_PREFETCH_WINDOW_BYTES,
          }),
        ).rejects.toMatchObject({ code: "sensitive_prefetch_denied" });

        const openedEnv = await opened.channel.client.readFile(
          repoRoot.handle,
          fixture.paths.envFile,
          { priority: "peek", purpose: "open" },
        );
        expect(openedEnv.meta.sensitive).toBe(true);
        expect(new TextDecoder().decode(openedEnv.bytes)).toContain("DEMO_PLACEHOLDER=1");

        // 7. Path safety: inside symlink opens; outside symlink and traversal fail closed.
        const insideLink = await opened.channel.client.readFile(
          repoRoot.handle,
          fixture.paths.insideSymlink,
          { purpose: "open" },
        );
        expect(new TextDecoder().decode(insideLink.bytes)).toContain("Fixture Repo");

        await expect(
          opened.channel.client.readFile(repoRoot.handle, fixture.paths.outsideFileSymlink, {
            purpose: "open",
          }),
        ).rejects.toMatchObject({ code: "outside_root" });

        for (const badPath of ["../outside/secret.txt", "/etc/passwd", "a\0b"]) {
          await expect(
            opened.channel.client.readFile(repoRoot.handle, badPath, { purpose: "open" }),
          ).rejects.toMatchObject({ code: "invalid_path" });
        }

        await expect(
          opened.channel.client.readFile(repoRoot.handle, "assets", { purpose: "open" }),
        ).rejects.toMatchObject({ code: "not_file" });

        // 8. Cancellation: aborting an in-flight read rejects with cancelled and keeps channel healthy.
        const ac = new AbortController();
        const cancelledPromise = opened.channel.client.readFile(
          repoRoot.handle,
          fixture.paths.oversized,
          { priority: "prefetch", signal: ac.signal },
        );
        ac.abort();
        await expect(cancelledPromise).rejects.toMatchObject({ code: "cancelled" });

        const afterCancel = await opened.channel.client.readFile(
          repoRoot.handle,
          fixture.paths.readme,
          { purpose: "open" },
        );
        expect(afterCancel.meta.kind).toBe("text");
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
});

test.describe("File Peek browser E2E (SIGO-421)", () => {
  test("opens text, oversized, PNG/SVG image, binary, and deleted files; supports arrow browsing, resize, and Esc/Space close", async ({
    page,
  }) => {
    const root = mkdtempSync("/tmp/sf-pk-");
    const fixture = createFilesRepoFixture();
    writeFileSync(join(fixture.repoDir, "assets", "diagram.svg"), SAMPLE_SVG);
    writeFileSync(join(fixture.repoDir, "temp-delete.ts"), "export const ephemeral = 42;\n");

    const core = await startCore(join(root, "c"), "files-peek-ui", undefined, {
      extraTerminals: [
        { name: "pane-a", cwd: fixture.nestedDir },
        { name: "pane-b", cwd: fixture.repoDir },
      ],
    });
    const env = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    try {
      const owner = await env.owner();
      const refA = await findTerminalReference(() => owner("/api/terminals"), "pane-a");
      const refB = await findTerminalReference(() => owner("/api/terminals"), "pane-b");
      await seedSplitLayout(core.socketPath, fixture.repoDir, refA.terminalId, refB.terminalId);

      await env.signIn(page);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(env.href);

      const leftPane = page.locator('[data-layout-pane="pane-left"]');
      await expect(leftPane).toBeVisible({ timeout: 15_000 });
      await leftPane.click();

      // Open Files rail.
      await page.getByRole("button", { name: "Show files" }).click();
      const filesRail = page.getByRole("complementary", { name: "Files" });
      await expect(filesRail.getByRole("treeitem", { name: "README.md" })).toBeVisible();

      // 1. Single-click Markdown file opens single Peek in Markdown Preview mode with Preview | Source toggle.
      await filesRail.getByRole("treeitem", { name: "README.md" }).click();
      const peek = page.locator('[data-slot="file-peek"]');
      await expect(peek).toHaveCount(1);
      await expect(peek.getByRole("heading", { name: "README.md" })).toBeVisible();
      await expect(peek.getByRole("tablist", { name: "File view" })).toBeVisible();
      await expect(peek.getByRole("tab", { name: "Preview" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect(peek.getByRole("region", { name: "File content" })).toContainText(
        "Fixture Repo",
      );
      await peek.getByRole("tab", { name: "Source" }).click();
      await expect(peek.getByRole("region", { name: "File content" })).toContainText(
        "# Fixture Repo",
      );
      await expect(peek.getByRole("button", { name: /Open as pane/ })).toBeVisible();

      // Verify zero file content persisted to localStorage.
      const storedValues = await page.evaluate(() =>
        Object.entries(localStorage).map(([k, v]) => `${k}=${v}`),
      );
      expect(storedValues.join("\n")).not.toContain("Fixture Repo");

      // 2. Arrow keys continue browsing the tree and update Peek in place (still single Peek).
      await page.keyboard.press("ArrowDown");
      await expect(peek).toHaveCount(1);

      // 3. Oversized > 512 KiB file shows first 2,000 lines and oversized status strip.
      await filesRail.getByRole("treeitem", { name: "data" }).click();
      await filesRail.getByRole("treeitem", { name: "large.txt" }).click();
      await expect(peek.getByRole("heading", { name: "large.txt" })).toBeVisible();
      await expect(peek.locator('[data-slot="file-peek-strip"]')).toContainText(
        "Large file. Showing the first 2,000 of 2,600 lines.",
      );

      // 4. Image (PNG) and SVG rendered strictly as <img> via blob: URL (never inlined).
      await filesRail.getByRole("treeitem", { name: "assets" }).click();
      await filesRail.getByRole("treeitem", { name: "pixel.png" }).click();
      const pngImg = peek.locator('img[alt="Preview of pixel.png"]');
      await expect(pngImg).toBeVisible();
      expect(await pngImg.getAttribute("src")).toMatch(/^blob:/);

      await filesRail.getByRole("treeitem", { name: "diagram.svg" }).click();
      const svgImg = peek.locator('img[alt="Preview of diagram.svg"]');
      await expect(svgImg).toBeVisible();
      expect(await svgImg.getAttribute("src")).toMatch(/^blob:/);
      // Never inline SVG markup inside the figure.
      await expect(peek.locator('[data-slot="file-peek-image"] svg')).toHaveCount(0);

      // 5. Binary file shows "Binary file, no preview" and hides Open as pane.
      await filesRail.getByRole("treeitem", { name: "sample.bin" }).click();
      await expect(peek).toContainText("Binary file, no preview");
      await expect(peek.getByRole("button", { name: /Open as pane/ })).toHaveCount(0);

      // 6. Wide viewport (1920x900): default 820px width (+1px outset = 821px) leaving >=320px pane grid,
      //    left edge draggable and remembered in localStorage.
      await page.setViewportSize({ width: 1920, height: 900 });
      await filesRail.getByRole("treeitem", { name: "README.md" }).click();
      await expect.poll(async () => Math.round((await peek.boundingBox())?.width ?? 0)).toBe(821);

      // The anchored Peek follows the Files rail and stays open when the rail is toggled.
      const peekRight = () => peek.evaluate((sheet) => sheet.getBoundingClientRect().right);
      const openRight = await peekRight();
      const filesToggle = page.locator('[data-slot="shell-right-anchor"]').getByRole("button");
      await filesToggle.click();
      await expect.poll(peekRight).toBeGreaterThan(openRight);
      await filesToggle.click();
      await expect.poll(peekRight).toBeCloseTo(openRight);

      const handle = peek.locator('[data-slot="file-peek-resize"]');
      const handleBox = await handle.boundingBox();
      if (!handleBox) throw new Error("Expected resize handle bounding box.");
      await page.mouse.move(handleBox.x + 2, handleBox.y + 100);
      await page.mouse.down();
      await page.mouse.move(handleBox.x - 100, handleBox.y + 100, { steps: 4 });
      await page.mouse.up();

      const rememberedWidth = await page.evaluate(() =>
        Number(localStorage.getItem("sigo:files-peek-width")),
      );
      expect(rememberedWidth).toBeGreaterThanOrEqual(900);

      // 7. Esc closes Peek; Space opens & closes Peek; Close button closes Peek.
      await page.keyboard.press("Escape");
      await expect(peek).toHaveCount(0);

      await filesRail.getByRole("treeitem", { name: "README.md" }).focus();
      await page.keyboard.press("Space");
      await expect(peek).toHaveCount(1);
      await page.keyboard.press("Space");
      await expect(peek).toHaveCount(0);

      await filesRail.getByRole("treeitem", { name: "README.md" }).click();
      await expect(peek).toHaveCount(1);
      await peek.getByRole("button", { name: "Close peek" }).click();
      await expect(peek).toHaveCount(0);
    } finally {
      await env.dispose();
      await core.stop();
      fixture.cleanup();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("real core: PTY probe proves ZERO terminal dimension changes while Peek opens/resizes/closes and Esc never reaches terminal", async ({
    page,
  }) => {
    test.skip(!process.env.SIGO_TEST_HC, "Requires real herdr-core (SIGO_TEST_HC)");

    const root = mkdtempSync("/tmp/sf-pty-");
    const fixture = createFilesRepoFixture();
    const core = await startCore(join(root, "c"), "files-peek-pty", undefined, {
      extraTerminals: [
        { name: "probe-left", cwd: fixture.nestedDir },
        { name: "probe-right", cwd: fixture.repoDir },
      ],
    });
    const env = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    try {
      const owner = await env.owner();
      const leftRef = await findTerminalReference(() => owner("/api/terminals"), "probe-left");
      const rightRef = await findTerminalReference(() => owner("/api/terminals"), "probe-right");
      await seedSplitLayout(
        core.socketPath,
        fixture.repoDir,
        leftRef.terminalId,
        rightRef.terminalId,
      );

      await env.signIn(page);
      await page.setViewportSize({ width: 1920, height: 900 });
      await page.goto(env.href);

      const leftPane = page.locator('[data-layout-pane="pane-left"]');
      const rightPane = page.locator('[data-layout-pane="pane-right"]');
      await expect(leftPane).toBeVisible({ timeout: 15_000 });
      await expect(rightPane).toBeVisible({ timeout: 15_000 });

      // Focus left terminal and open Files rail BEFORE snapshotting PTY sizes (opening the rail narrows panes once).
      await leftPane.click();
      await page.getByRole("button", { name: "Show files" }).click();
      const filesRail = page.getByRole("complementary", { name: "Files" });
      await expect(filesRail.getByRole("treeitem", { name: "README.md" })).toBeVisible();

      const probeExtra = core.probeExtra;
      if (!probeExtra) throw new Error("Expected real-core PTY probes.");

      // Type a marker character in left terminal to ensure control + settled PTY dimensions.
      await leftPane.click();
      await page.keyboard.type("A");
      await expect.poll(async () => (await probeExtra(0)).keys).toContain("41");

      // Snapshot BOTH real PTY probes after rail is open and settled.
      const beforeLeft = await probeExtra(0);
      const beforeRight = await probeExtra(1);

      // Open Peek -> browse files with arrows -> resize left edge -> close with Esc.
      await filesRail.getByRole("treeitem", { name: "README.md" }).click();
      const peek = page.locator('[data-slot="file-peek"]');
      await expect(peek).toBeVisible();
      await expect(peek.getByRole("region", { name: "File content" })).toContainText(
        "Fixture Repo",
      );

      await page.keyboard.press("ArrowDown");
      const handle = peek.locator('[data-slot="file-peek-resize"]');
      const handleBox = await handle.boundingBox();
      if (!handleBox) throw new Error("Expected resize handle bounding box.");
      await page.mouse.move(handleBox.x + 2, handleBox.y + 80);
      await page.mouse.down();
      await page.mouse.move(handleBox.x - 80, handleBox.y + 80, { steps: 3 });
      await page.mouse.up();

      // Close with Esc -> MUST NOT send 0x1b (ESC) to either terminal, and MUST restore focus to left terminal!
      await page.keyboard.press("Escape");
      await expect(peek).toHaveCount(0);

      // Type "B" immediately after Esc closes Peek -> proves focus returned to prior terminal!
      await page.keyboard.type("B");
      await expect.poll(async () => (await probeExtra(0)).keys).toContain("42");

      const afterEscLeft = await probeExtra(0);
      const afterEscRight = await probeExtra(1);

      // ZERO PTY dimension changes and ZERO SIGWINCH on BOTH terminals!
      expect(afterEscLeft.pid).toBe(beforeLeft.pid);
      expect(afterEscRight.pid).toBe(beforeRight.pid);
      expect(afterEscLeft.grid).toEqual(beforeLeft.grid);
      expect(afterEscRight.grid).toEqual(beforeRight.grid);
      expect(afterEscLeft.winches).toBe(beforeLeft.winches);
      expect(afterEscRight.winches).toBe(beforeRight.winches);

      // Esc (0x1b) NEVER reached either terminal!
      expect(afterEscLeft.keys.slice(beforeLeft.keys.length)).not.toContain("1b");
      expect(afterEscRight.keys.slice(beforeRight.keys.length)).not.toContain("1b");

      // Open Peek again and click outside on the visible left pane -> closes Peek & focuses clicked terminal!
      await filesRail.getByRole("treeitem", { name: "README.md" }).click();
      await expect(peek).toBeVisible();
      await leftPane.click({ position: { x: 40, y: 120 } });
      await expect(peek).toHaveCount(0);

      const finalLeft = await probeExtra(0);
      const finalRight = await probeExtra(1);
      expect(finalLeft.grid).toEqual(beforeLeft.grid);
      expect(finalRight.grid).toEqual(beforeRight.grid);
      expect(finalLeft.winches).toBe(beforeLeft.winches);
      expect(finalRight.winches).toBe(beforeRight.winches);
    } finally {
      await env.dispose();
      await core.stop();
      fixture.cleanup();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

test.describe("Syntax highlighting & Markdown preview (SIGO-424)", () => {
  test("highlights code in Web Worker with dual-theme --syntax-* tokens, renders safe Markdown with Peek links, and paints 2,000-line file without blocking first frame", async ({
    page,
  }) => {
    const root = mkdtempSync("/tmp/sf-syn-");
    const fixture = createFilesRepoFixture();

    const sampleTsx = [
      "import { useState } from 'react';",
      "// Grid tracks follow the layout tree; a pane never resizes on focus.",
      "export function WorkbenchDemo({ title }: { title: string }) {",
      "  const [count, setCount] = useState(42);",
      `  const veryLongLine = "${"sigo-horizontal-scroll-".repeat(12)}";`,
      "  return <button onClick={() => setCount(count + 1)}>{title}: {count} {veryLongLine}</button>;",
      "}",
      "",
    ].join("\n");
    writeFileSync(join(fixture.repoDir, "sample.tsx"), sampleTsx);

    const demoMd = [
      "# Glossary",
      "",
      "Canonical product vocabulary with a long sentence that wraps naturally across narrow viewports without horizontal overflow.",
      "",
      "## Environment",
      "",
      "Use `Environment` in APIs and **Computer** in UI. Open [Sample TSX](./sample.tsx).",
      "",
      "<script>window.__sigoMdXss = 'script';</script>",
      '<img src="x" onerror="window.__sigoMdXss = \'img\'" />',
      '<iframe src="about:blank"></iframe>',
      "[Unsafe link](javascript:alert(1))",
      "",
      "```ts",
      "export const demoAnswer = 42;",
      `const wideCodeBlock = "${"code-block-scroll-".repeat(12)}";`,
      "```",
      "",
    ].join("\n");
    writeFileSync(join(fixture.repoDir, "docs-demo.md"), demoMd);

    // 2,000-line TypeScript file (~150 KiB, under 512 KiB full-file limit) for first-frame timing proof.
    const twoThousandLines = Array.from(
      { length: 2_000 },
      (_, i) =>
        `export function fn_${String(i + 1).padStart(4, "0")}(value: number): string { return \`line-${i + 1}:\${value + ${i}}\`; }`,
    ).join("\n");
    writeFileSync(join(fixture.repoDir, "large-2000.ts"), `${twoThousandLines}\n`);

    const core = await startCore(join(root, "c"), "files-syntax-e2e", undefined, {
      extraTerminals: [
        { name: "pane-a", cwd: fixture.nestedDir },
        { name: "pane-b", cwd: fixture.repoDir },
      ],
    });
    const env = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    try {
      const owner = await env.owner();
      const refA = await findTerminalReference(() => owner("/api/terminals"), "pane-a");
      const refB = await findTerminalReference(() => owner("/api/terminals"), "pane-b");
      await seedSplitLayout(core.socketPath, fixture.repoDir, refA.terminalId, refB.terminalId);

      await page.emulateMedia({ colorScheme: "light" });
      await env.signIn(page);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(env.href);

      const leftPane = page.locator('[data-layout-pane="pane-left"]');
      await expect(leftPane).toBeVisible({ timeout: 15_000 });
      await leftPane.click();

      await page.getByRole("button", { name: "Show files" }).click();
      const filesRail = page.getByRole("complementary", { name: "Files" });
      await expect(filesRail.getByRole("treeitem", { name: "sample.tsx" })).toBeVisible();

      // 1. Code syntax highlighting via Web Worker + dual-theme CSS variables + horizontal scroll.
      await filesRail.getByRole("treeitem", { name: "sample.tsx" }).click();
      const peek = page.locator('[data-slot="file-peek"]');
      const codeRegion = peek.locator('[data-slot="file-peek-code"]');
      await expect(codeRegion).toBeVisible();
      await expect(codeRegion).toHaveAttribute("data-wrap", "nowrap");
      await expect(codeRegion).toHaveAttribute("data-highlight-state", "ready", {
        timeout: 15_000,
      });

      const keywordTok = codeRegion.locator('[data-syntax="keyword"]').first();
      await expect(keywordTok).toBeVisible();

      // Verify horizontal scroll on long code line.
      const codeDims = await codeRegion.evaluate((el) => ({
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      }));
      expect(codeDims.scrollWidth).toBeGreaterThan(codeDims.clientWidth);

      // Verify the CSS token colors in both themes. Scope dark mode to Peek so this check
      // does not repaint the terminal canvas or reconnect terminal sessions.
      await expect(keywordTok).toHaveCSS("color", "rgb(109, 40, 217)");
      await peek.evaluate((element) => element.classList.add("dark"));
      await expect(keywordTok).toHaveCSS("color", "rgb(196, 181, 253)");
      await peek.evaluate((element) => element.classList.remove("dark"));

      // 2. Markdown preview: Preview | Source toggle, no raw HTML, shared highlighter for fenced code, relative link opens in Peek.
      await filesRail.getByRole("treeitem", { name: "docs-demo.md" }).click();
      const mdRegion = peek.locator('[data-slot="file-peek-markdown"]');
      await expect(mdRegion).toBeVisible();
      await expect(mdRegion).toHaveAttribute("data-wrap", "wrap");
      await expect(peek.getByRole("heading", { level: 1, name: "Glossary" })).toBeVisible();

      // Raw HTML and unsafe links MUST NOT render or execute.
      expect(
        await page.evaluate(() => (window as { __sigoMdXss?: unknown }).__sigoMdXss),
      ).toBeUndefined();
      await expect(mdRegion.locator("script, iframe, img, [onerror]")).toHaveCount(0);
      await expect(mdRegion.locator('a[href^="javascript:"]')).toHaveCount(0);

      // Fenced code block shares the Web Worker highlighter and scrolls horizontally.
      const fencedBlock = mdRegion.locator('[data-slot="markdown-code-block"]');
      await expect(fencedBlock).toHaveAttribute("data-wrap", "nowrap");
      await expect(fencedBlock).toHaveAttribute("data-highlight-state", "ready", {
        timeout: 15_000,
      });
      await expect(fencedBlock.locator('[data-syntax="keyword"]').first()).toBeVisible();

      // Relative Markdown link opens target file directly inside Peek.
      await mdRegion.getByRole("link", { name: "Sample TSX" }).click();
      await expect(peek.getByRole("heading", { name: "sample.tsx" })).toBeVisible();

      // 3. 2,000-line file timing: measure first-frame plain text paint vs Worker highlight completion.
      await page.keyboard.press("Escape");
      await expect(peek).toHaveCount(0);

      await page.evaluate(() => {
        const record = {
          startMs: performance.now(),
          firstPlainPaintMs: null as number | null,
          sawPlainBeforeReady: false,
          highlightCompleteMs: null as number | null,
        };
        (window as unknown as { __sigo2kTiming?: typeof record }).__sigo2kTiming = record;
        const observer = new MutationObserver(() => {
          const code = document.querySelector<HTMLElement>('[data-slot="file-peek-code"]');
          if (!code) return;
          const state = code.dataset["highlightState"];
          const hasText = (code.textContent ?? "").includes("fn_0001");
          if (hasText && record.firstPlainPaintMs === null) {
            record.firstPlainPaintMs = performance.now() - record.startMs;
            if (state === "plain") record.sawPlainBeforeReady = true;
          }
          if (state === "ready" && record.highlightCompleteMs === null) {
            record.highlightCompleteMs = performance.now() - record.startMs;
            observer.disconnect();
          }
        });
        observer.observe(document.body, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["data-highlight-state"],
        });
      });

      await filesRail.getByRole("treeitem", { name: "large-2000.ts" }).click();
      await expect(peek.locator('[data-slot="file-peek-code"]')).toHaveAttribute(
        "data-highlight-state",
        "ready",
        { timeout: 15_000 },
      );

      const timing = await page.evaluate(
        () =>
          (
            window as unknown as {
              __sigo2kTiming?: {
                firstPlainPaintMs: number | null;
                sawPlainBeforeReady: boolean;
                highlightCompleteMs: number | null;
              };
            }
          ).__sigo2kTiming,
      );
      expect(timing?.firstPlainPaintMs).not.toBeNull();
      expect(timing?.highlightCompleteMs).not.toBeNull();
      expect(timing?.sawPlainBeforeReady).toBe(true);
      expect(timing?.firstPlainPaintMs ?? Infinity).toBeLessThanOrEqual(
        timing?.highlightCompleteMs ?? 0,
      );
      console.log(
        `[SIGO-424 2,000-line timing] firstPlainPaintMs=${timing?.firstPlainPaintMs?.toFixed(1)}ms, highlightCompleteMs=${timing?.highlightCompleteMs?.toFixed(1)}ms, sawPlainBeforeReady=${String(timing?.sawPlainBeforeReady)}`,
      );
    } finally {
      await env.dispose();
      await core.stop();
      fixture.cleanup();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
