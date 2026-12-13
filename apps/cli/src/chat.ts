import { join } from "node:path";

import { chatBridgeMain } from "@sigo/conversations/server";

import type { CliContext } from "./context.ts";
import { CliFailure } from "./output.ts";

export async function chat(
  context: CliContext,
  options: { executable: string; bridges: string | undefined; conversation: string | undefined },
  agent: string,
): Promise<void> {
  const { output, stateDirectory } = context;
  const args = [agent, "--executable", options.executable];
  if (options.bridges) args.push("--bridges", options.bridges);
  if (options.conversation) args.push("--conversation", options.conversation);
  const status = await chatBridgeMain(args, join(stateDirectory, "chat-bridges"), {
    reportUsage: false,
    ...(output.json && {
      output: {
        write(text: string | Uint8Array): boolean {
          output.record({
            schemaVersion: 1,
            type: "chat_output",
            text: Buffer.from(text).toString("utf8"),
          });
          return true;
        },
      },
    }),
  });
  if (status === 2)
    throw new CliFailure(
      "usage",
      "Invalid agent name, executable path, bridge path, or conversation ID.",
      "sigo chat --help",
    );
  await output.result({ type: "chat_exit", status });
  context.process.exitCode = status;
}
