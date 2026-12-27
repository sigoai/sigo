// Gate 9b: how long after the mouse button goes down the content on screen is the one clicked, for
// every way to bring something to the front with the mouse, in a workbench as large as a busy one.
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { splitTreeRect } from "../lib/geometry.ts";
import { percentileRank } from "../lib/metrics-parse.ts";
import { runDriver } from "../lib/native-driver.ts";
import {
  launchPackagedNshApp,
  startProductPathStack,
  type AppBuildMode,
} from "../lib/product-env.ts";
import { startQuietSampler, waitForQuietMachine } from "../lib/quiet-guard.ts";
import type { LayoutSpaceSeed } from "../lib/shared/topology.ts";
import type { SwitchCheck, SwitchLatency } from "../lib/types.ts";

export interface SwitchCheckOptions {
  readonly appBundlePath: string;
  readonly appMode: AppBuildMode;
  readonly daemonBin?: string;
  readonly maxLoad?: number;
  readonly skipQuietWait?: boolean;
  /** Clicks on each of the two places of a case. */
  readonly rounds?: number;
}

const ORIGIN = { x: 160, y: 100 } as const;
const WINDOW = { width: 1440, height: 900 } as const;
const SPACES = 12;
const TABS = 4;
const AGENTS = 20;
/** The tab of the first Space that is split. The other tabs have one pane. */
const SPLIT_TAB = 1;
const SPLIT_PANES = 4;
/** Where the terminals of the second Space start. */
const SECOND_SPACE = TABS + SPLIT_PANES - 1;
/** One agent in the first Space and the rest after it, so two Spaces have one near the top. */
const isAgent = (n: number) => n === 0 || (n >= SECOND_SPACE && n < SECOND_SPACE + AGENTS - 1);

/** Fills the screen with one letter, so any two terminals differ everywhere, and then waits. */
const FILL = `#!/bin/sh
line=$(printf "%0200d" 0 | tr 0 "$1")
i=0
while [ $i -lt 120 ]; do echo "$line"; i=$((i + 1)); done
`;
/** What a coding agent tells core, which makes it one. */
const REPORT = String.raw`printf '\033]7501;state=idle:app=claude-code\033\\'
`;
const WAIT = "read -r _\n";

const clicksSchema = z.object({
  clicks: z.array(
    z.object({
      element: z.string(),
      first: z.boolean(),
      frames: z.number(),
      elementMs: z.number().optional(),
      contentMs: z.number().optional(),
    }),
  ),
});

const agentRow = (terminalId: string | undefined) => `sidebar-row-agent:*${terminalId ?? ""}`;
const round = (value: number) => Math.round(value * 100) / 100;

function summarize(name: SwitchLatency["name"], json: string): SwitchLatency {
  const { clicks } = clicksSchema.parse(JSON.parse(json) as unknown);
  const content = (first: boolean) =>
    clicks.filter((click) => click.first === first).map((click) => click.contentMs);
  const again = content(false);
  const shown = again.filter((ms) => ms !== undefined);
  return {
    name,
    clicks: again.length,
    // A click that showed nothing new is a failure, not a sample to leave out.
    missed: again.length - shown.length,
    p50Ms: round(percentileRank(shown, 0.5)),
    p95Ms: round(percentileRank(shown, 0.95)),
    maxMs: round(percentileRank(shown, 1)),
    firstMs: content(true)
      .filter((ms) => ms !== undefined)
      .map(round),
  };
}

export async function runSwitchCheck(
  options: SwitchCheckOptions,
  gateDir: string,
): Promise<SwitchCheck> {
  const loadBefore = await waitForQuietMachine({
    ...(options.maxLoad !== undefined && { maxLoad: options.maxLoad }),
    ...(options.skipQuietWait !== undefined && { skipWait: options.skipQuietWait }),
  });
  const stack = await startProductPathStack({
    ...(options.daemonBin !== undefined && { daemonBin: options.daemonBin }),
    logDir: join(gateDir, "switch"),
  });
  try {
    const fill = join(stack.root, "fill");
    const agent = join(stack.root, "claude");
    writeFileSync(fill, FILL + WAIT);
    writeFileSync(agent, FILL + REPORT + WAIT);
    chmodSync(fill, 0o755);
    chmodSync(agent, 0o755);
    let started = 0;
    const terminal = async () => {
      const n = started;
      started += 1;
      const letter = String.fromCodePoint(65 + (n % 26));
      return stack.spawnCommand(`switch-${n}`, [isAgent(n) ? agent : fill, letter]);
    };
    const terminals: string[] = [];
    const spaces: LayoutSpaceSeed[] = [];
    for (let s = 0; s < SPACES; s += 1) {
      const tabs = [];
      for (let t = 0; t < TABS; t += 1) {
        const id = `s${s}t${t}`;
        const panes = [];
        const count = t === SPLIT_TAB && s < SPACES / 3 ? SPLIT_PANES : 1;
        for (let p = 0; p < count; p += 1) {
          const terminalId = await terminal();
          terminals.push(terminalId);
          panes.push({
            id: `${id}p${p}`,
            type: "block" as const,
            content: { terminal: terminalId },
          });
        }
        tabs.push({ id, name: id, root: { id: `${id}r`, type: "row" as const, children: panes } });
      }
      spaces.push({ id: `s${s}`, name: `space ${s}`, folder: "", tabs });
    }
    await stack.seedLayout(spaces);

    const app = await launchPackagedNshApp({
      stack,
      appBundlePath: options.appBundlePath,
      mode: options.appMode,
    });
    try {
      const { width, height } = WINDOW;
      runDriver(["move-resize", app.pid, ORIGIN.x, ORIGIN.y, width, height].map(String));
      runDriver(["activate", String(app.pid)]);
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      const sampler = startQuietSampler({
        roles: { appPids: [app.pid], daemonPids: [stack.daemonPid], corePids: [stack.corePid] },
        ruleMode: "strict",
        initialLoadBefore: loadBefore,
      });
      const stage = splitTreeRect({
        windowWidth: width,
        windowHeight: height,
        sidebarCollapsed: false,
        hasLayoutTree: true,
      });
      const roi = [stage.x, stage.y, stage.width, stage.height].map(Math.round).join(",");
      const measure = (name: SwitchLatency["name"], from: string, to: string) => {
        const rounds = String(options.rounds ?? 10);
        const json = runDriver(["click-to-pixel", String(app.pid), rounds, roi, from, to]);
        writeFileSync(join(gateDir, `switch-${name}.json`), json);
        return summarize(name, json);
      };
      const switches = [
        measure("tab", `tab-s0t${SPLIT_TAB}`, "tab-s0t0"),
        measure("space", "sidebar-row-space:*s1", "sidebar-row-space:*s0"),
        // The first tab of the first Space, and the first tab of the second one.
        measure("agent", agentRow(terminals[SECOND_SPACE]), agentRow(terminals[0])),
      ];
      return { switches, quiet: await sampler.stop() };
    } finally {
      await app.close();
    }
  } finally {
    await stack.stop();
  }
}
