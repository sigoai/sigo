import { rmSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { parseArgs } from "node:util";

import { BRIDGE_AGENTS, bridgeAgentAt } from "./bridge-protocol.ts";
import { runChatBridge } from "./chat-bridge-run.ts";

/** `sigo chat` arguments, or undefined when they are not valid. */
function bridgeArgs(args: readonly string[]) {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...args],
      options: {
        bridges: { type: "string" },
        conversation: { type: "string" },
        executable: { type: "string" },
      },
      allowPositionals: true,
    });
  } catch {
    // Unknown or incomplete flags: the caller prints the usage.
    return undefined;
  }
  const { positionals, values } = parsed;
  const { executable, bridges, conversation } = values;
  const [name = ""] = positionals;
  const agent = Object.hasOwn(BRIDGE_AGENTS, name) ? BRIDGE_AGENTS[name] : undefined;
  const valid =
    positionals.length === 1 &&
    (bridges === undefined || isAbsolute(bridges)) &&
    (conversation === undefined || /^[\w-]{1,64}$/.test(conversation));
  if (!agent || !valid || executable === undefined || !isAbsolute(executable)) return undefined;
  return {
    agent: bridgeAgentAt(agent, executable),
    ...(bridges !== undefined && { bridges }),
    ...(conversation !== undefined && { conversation }),
  };
}

/**
 * `sigo chat <agent> --executable <path> [--bridges <folder>] [--conversation <id>]`: the Chat bridge on this
 * terminal's standard streams, starting the agent at `path` (absolute, from host runtime discovery) and listening in
 * `folder` (default `defaultBridges`) where Host daemon looks for it. With `id`, which the Create menu puts in
 * the terminal's command so a rerun or a restore passes it again, it records its conversation under that name and
 * reopens it on the next run. Resolves with the exit code.
 */
export async function chatBridgeMain(
  args: readonly string[],
  defaultBridges: string,
  options: { output?: Pick<NodeJS.WritableStream, "write">; reportUsage?: boolean } = {},
): Promise<number> {
  const parsed = bridgeArgs(args);
  if (!parsed) {
    if (options.reportUsage !== false)
      process.stderr.write(
        `Usage: sigo chat <${Object.keys(BRIDGE_AGENTS).join("|")}> --executable <path> [--bridges <folder>] [--conversation <id>]\n`,
      );
    return 2;
  }
  const { agent, bridges: folder = defaultBridges, conversation } = parsed;
  // shortcut: records are never removed (one small file per bridge terminal ever opened); prune them if that adds up.
  const conversationFile = conversation && join(folder, "conversations", `${conversation}.json`);
  const socketPath = join(folder, `${process.pid}.sock`);
  // Ctrl+C or a closed terminal ends the bridge at once; its socket must not outlive it.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.once(signal, () => {
      rmSync(socketPath, { force: true });
      process.exit(128 + (signal === "SIGHUP" ? 1 : signal === "SIGINT" ? 2 : 15));
    });
  }
  return runChatBridge({
    agent,
    socketPath,
    cwd: process.cwd(),
    input: process.stdin,
    output: options.output ?? process.stdout,
    conversationFile,
  });
}
