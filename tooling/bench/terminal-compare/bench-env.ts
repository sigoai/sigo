// Shared isolated core wrapper and external output schemas for benchmark scripts (SIGO-318).
import { execFileSync } from "node:child_process";
import { join } from "node:path";

import { z } from "zod";

/** Exact POSIX byte count of `seq 1 2000000` (1..9(2) + 10..99(3) + ... + 1000000..2000000(8)). */
export const SEQ_2M_BYTES = 14_888_897;

const hcRunResultSchema = z.object({
  address: z.string().min(1),
});

export interface IsolatedCoreContext {
  readonly hc: string;
  readonly root: string;
  readonly socket: string;
  readonly env: Record<string, string>;
}

/** Build isolated core environment variables and context object to avoid passing (hc, env, root) everywhere. */
export function createIsolatedCoreContext(root: string): IsolatedCoreContext {
  const hc = execFileSync("sh", ["-c", "command -v hc"], { encoding: "utf8" }).trim();
  const socket = join(root, "herdr-core", "default.sock");
  const env: Record<string, string> = {
    HOME: root,
    PATH: process.env.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin",
    XDG_RUNTIME_DIR: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
    SIGO_STATE_DIR: join(root, "state"),
    HC_SOCKET: socket,
  };
  return { hc, root, socket, env };
}

/** Execute an hc subcommand within the specified isolated core context. */
export function runHc(ctx: IsolatedCoreContext, args: readonly string[]): string {
  return execFileSync(ctx.hc, [...args], {
    env: ctx.env,
    cwd: ctx.root,
    encoding: "utf8",
    timeout: 15_000,
  });
}

/** Launch a clean `zsh -f` terminal inside the isolated core and return its validated terminal address. */
export function spawnCleanShell(ctx: IsolatedCoreContext, name: string): string {
  const raw = runHc(ctx, [
    "run",
    "--bg",
    "--no-parent",
    "--no-notify",
    "--name",
    name,
    "/usr/bin/env",
    "-i",
    `HOME=${ctx.root}`,
    "PATH=/usr/bin:/bin:/usr/sbin:/sbin",
    "TERM=xterm-256color",
    "/bin/zsh",
    "-f",
  ]);
  const parsed = hcRunResultSchema.safeParse(JSON.parse(raw) as unknown);
  if (!parsed.success) throw new Error(`hc run 输出缺少合法 address：${raw}`);
  return parsed.data.address;
}

/** Build single-pane (BenchSingle) and five-pane (4 flooding top + 1 interactive bottom, BenchFive) layout documents. */
export function buildBenchSpaces(mainAddr: string, floodAddrs: readonly string[]) {
  return [
    {
      id: "bench-single",
      name: "BenchSingle",
      folder: "",
      tabs: [
        {
          id: "single-tab",
          name: "Single",
          root: { type: "block", id: "single-pane", content: { terminal: mainAddr } },
        },
      ],
    },
    {
      id: "bench-five",
      name: "BenchFive",
      folder: "",
      tabs: [
        {
          id: "five-tab",
          name: "FivePane",
          root: {
            type: "column",
            id: "five-root",
            children: [
              {
                type: "row",
                id: "five-top",
                children: floodAddrs.map((terminal, i) => ({
                  type: "block",
                  id: `flood-pane-${i}`,
                  content: { terminal },
                })),
              },
              { type: "block", id: "five-main-pane", content: { terminal: mainAddr } },
            ],
          },
        },
      ],
    },
  ];
}
