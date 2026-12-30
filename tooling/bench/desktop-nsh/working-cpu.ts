// Compare visible output, title-only traffic and native animation on the same mounted terminal.
import { execFileSync } from "node:child_process";
import { unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { withDisplayLock } from "./lib/device-lock.ts";
import { assertAutomationClient, sleepMs, waitForCondition } from "./lib/idle-harness.ts";
import { sampleSteadyWindow } from "./lib/idle-metrics.ts";
import { runDriver } from "./lib/native-driver.ts";
import {
  BENCH_ROOT,
  REPO_ROOT,
  launchPackagedNshApp,
  resolvePackagedAppPath,
  resolveSigoDaemonBinary,
  startProductPathStack,
} from "./lib/product-env.ts";
import type { LayoutTabSeed } from "./lib/shared/topology.ts";

const agentList = z.object({ agents: z.array(z.object({ state: z.string() })).length(22) });

async function measureWorkingCpu() {
  const daemonBin = resolveSigoDaemonBinary();
  const stack = await startProductPathStack({ daemonBin });
  try {
    const tabs: LayoutTabSeed[] = [];
    for (let i = 0; i < 22; i++) {
      const terminal = await stack.spawnCommand(`agent-${i}`, [
        "python3",
        join(BENCH_ROOT, "helpers/title-agent.py"),
        String(i),
        stack.root,
      ]);
      tabs.push({
        id: `tab-${i}`,
        name: String(i + 1),
        root: { id: `pane-${i}`, type: "block", content: { terminal } },
      });
    }
    await stack.seedLayout([{ id: "sp-main", name: "Bench", folder: stack.root, tabs }]);
    const app = await launchPackagedNshApp({
      stack,
      appBundlePath: resolvePackagedAppPath("automation", process.argv[2]),
      mode: "automation",
    });
    try {
      const client = await assertAutomationClient(app);
      runDriver(["activate", String(app.pid)]);
      await client.windowSetSize({ width: 1280, height: 820 });
      await client.layoutDispatchIntent({ type: "selectTab", tabId: "tab-0" });
      await waitForCondition(
        async () => (await client.paneMetrics("pane-0")).visible,
        "first pane",
      );
      for (const mode of ["idle", "working", "titles", "output", "minimized"]) {
        if (mode === "minimized") {
          unlinkSync(join(stack.root, "output"));
          await client.windowMinimize();
        } else if (mode !== "idle") {
          writeFileSync(join(stack.root, mode), "");
        }
        await waitForCondition(
          async () => (await client.windowPlacement()).visible === (mode !== "minimized"),
          `window visibility for ${mode}`,
        );
        if (mode === "idle" || mode === "working") {
          // Layout metadata can predate a status change. Check the live roster before sampling.
          await waitForCondition(() => {
            const raw = execFileSync(daemonBin, ["agent", "list", "--json"], {
              env: stack.core.env,
              cwd: stack.root,
              encoding: "utf8",
              timeout: 5_000,
            });
            const { agents } = agentList.parse(JSON.parse(raw));
            const count = (state: string) => agents.filter((agent) => agent.state === state).length;
            return mode === "idle"
              ? count("Idle") === 22
              : count("In progress") === 4 && count("Needs you") === 1 && count("Idle") === 17;
          }, `agent states for ${mode}`);
        }
        if (mode === "titles") {
          await waitForCondition(
            async () =>
              (await client.layoutSnapshot()).panes.some((pane) => pane.title === "Task 0"),
            "stable title without spinner",
          );
        }
        // Give the initial mounts and app startup longer than a steady-state mode change.
        await sleepMs(mode === "idle" ? 8_000 : 2_000);
        const before = await client.paneMetrics("pane-0");
        const { roles, quiet } = await sampleSteadyWindow({
          durationSec: 10,
          warmupSec: 0,
          resolveAppPids: () => [app.pid],
          daemonPids: [stack.daemonPid],
          corePids: [stack.corePid],
          ruleMode: "strict",
        });
        const after = await client.paneMetrics("pane-0");
        const bytes = after.outputBytes - before.outputBytes;
        const renders = after.renderCount - before.renderCount;
        if ((await client.windowPlacement()).visible !== (mode !== "minimized")) {
          throw new Error(`Window visibility changed during ${mode}. Repeat the measurement.`);
        }
        if (["titles", "output", "minimized"].includes(mode) && bytes === 0) {
          throw new Error(`No terminal traffic during ${mode}. Check the agent fixture.`);
        }
        if (mode === "output" && renders === 0) {
          throw new Error("No text was rendered. Keep the benchmark window unobscured and retry.");
        }
        console.log(
          JSON.stringify({
            mode,
            desktop: roles.desktop.cpuPercentMean,
            host: roles.hostDaemon.cpuPercentMean,
            core: roles.core.cpuPercentMean,
            bytes,
            renders,
            quiet: quiet.valid,
          }),
        );
      }
    } finally {
      await app.close();
    }
  } finally {
    await stack.stop();
  }
}

await withDisplayLock(
  { repoRoot: REPO_ROOT, owner: "working-cpu", command: "working-cpu.ts" },
  measureWorkingCpu,
);
