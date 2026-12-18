import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, type Locator, type Page } from "@playwright/test";
import { z } from "zod";

import { terminalDirectorySchema } from "../../contexts/terminals/src/contract.ts";
import { coreRpc, layoutRpc, readProbe, startCore, type ProbeReading } from "./core-fixture.ts";
import { createFilesRepoFixture, type FilesRepoFixture } from "./files-repo-fixture.ts";
import { startLocalEnvironment } from "./local-environment.ts";
import { TOGGLE_SCRATCH_KEY } from "./scratch-chord.ts";

const coreTerminalFactsSchema = z.object({
  address: z.string(),
  state: z.enum(["live", "finished"]),
  cwd: z.string().optional(),
  cols: z.number().int().optional(),
  rows: z.number().int().optional(),
  size: z.object({ cols: z.number().int(), rows: z.number().int() }).optional(),
  labels: z.record(z.string(), z.string()).optional(),
});

const coreScreenSchema = z.object({
  text: z.string(),
});

const coreListSchema = z.object({
  terminals: z.array(coreTerminalFactsSchema),
});

export type CoreTerminalFacts = z.infer<typeof coreTerminalFactsSchema>;

export interface ScratchWorkbenchFixture {
  readonly root: string;
  readonly page: Page;
  readonly files: FilesRepoFixture;
  readonly socketPath: string;
  readonly scratchSheet: Locator;
  readonly mainPane: Locator;
  readonly pressToggleScratch: () => Promise<void>;
  readonly probe: () => Promise<ProbeReading>;
  readonly readTerminalFacts: (address: string) => Promise<CoreTerminalFacts>;
  readonly readTerminalScreen: (address: string, lines?: number) => Promise<string>;
  readonly listCoreTerminals: () => Promise<CoreTerminalFacts[]>;
  readonly readDirectory: () => Promise<z.infer<typeof terminalDirectorySchema>>;
}

export interface ScratchWorkbenchOptions {
  readonly cwdKind?: "nested-git" | "repo-root" | "non-git";
  readonly viewport?: { readonly width: number; readonly height: number };
}

/**
 * Shared real-core workbench fixture for Scratch terminal E2E tests (SIGO-604..611).
 * Always cleans up Host daemon, isolated `herdr-core`, temp Git repos, and temp state in `finally`.
 */
export async function withScratchWorkbench(
  page: Page,
  exercise: (fixture: ScratchWorkbenchFixture) => Promise<void>,
  options: ScratchWorkbenchOptions = {},
): Promise<void> {
  const root = mkdtempSync("/tmp/sigo-scratch-e2e-");
  let files: FilesRepoFixture | undefined;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  try {
    files = createFilesRepoFixture();
    const paneCwd =
      options.cwdKind === "non-git"
        ? files.nonRepoDir
        : options.cwdKind === "repo-root"
          ? files.repoDir
          : files.nestedDir;

    core = await startCore(join(root, "core"), "scratch-main-pane", undefined, {
      probeCwd: paneCwd,
    });
    expect(
      (
        await layoutRpc(core.socketPath, "doc.set", {
          version: 0,
          value: {
            spaces: [
              {
                id: "scratch-space",
                name: "Scratch Space",
                folder: paneCwd,
                tabs: [
                  {
                    id: "scratch-tab",
                    name: "Scratch Tab",
                    root: { id: "main-pane", type: "block", content: { terminal: "t7" } },
                  },
                ],
              },
            ],
          },
        })
      ).result,
    ).toEqual({ version: 1 });

    const environment = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    const owner = await environment.owner();
    try {
      const viewport = options.viewport ?? { width: 1440, height: 900 };
      await page.setViewportSize(viewport);
      await environment.signIn(page);
      await page.goto(environment.href);

      const mainPane = page.locator('[data-layout-pane="main-pane"]');
      await expect(mainPane).toBeVisible();
      const mainInput = mainPane.getByRole("textbox", { name: "Terminal input" });
      await expect(mainInput).toBeAttached();
      await mainPane.click();
      await expect(mainInput).toBeFocused();

      const coreSocket = core.socketPath;
      const monitor = core.monitor;
      if (!monitor) throw new Error("Missing real-core probe monitor");

      const probe = async () => {
        const reading = await readProbe(monitor);
        if (!reading) throw new Error("Probe reading unavailable");
        return reading;
      };

      // Wait until the layout pane has completed its initial attention takeover and PTY sizing.
      await expect.poll(async () => (await probe()).grid[0]).toBeGreaterThan(80);

      await exercise({
        root,
        page,
        files,
        socketPath: coreSocket,
        scratchSheet: page.locator("[data-scratch-sheet]"),
        mainPane,
        pressToggleScratch: () => page.keyboard.press(TOGGLE_SCRATCH_KEY),
        probe,
        async readTerminalFacts(address: string) {
          const reply = await coreRpc(coreSocket, "terminal.get", { terminal: address });
          return coreTerminalFactsSchema.parse(reply.result);
        },
        async readTerminalScreen(address: string, lines = 50) {
          const reply = await coreRpc(coreSocket, "terminal.read", { terminal: address, lines });
          return coreScreenSchema.parse(reply.result).text;
        },
        async listCoreTerminals() {
          const reply = await coreRpc(coreSocket, "terminal.list", { all: true });
          return coreListSchema.parse(reply.result).terminals;
        },
        async readDirectory() {
          const response = await owner("/api/terminals");
          expect(response.status).toBe(200);
          return terminalDirectorySchema.parse(await response.json());
        },
      });
    } finally {
      await environment.dispose();
    }
  } finally {
    try {
      await core?.stop();
    } finally {
      try {
        files?.cleanup();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
}
