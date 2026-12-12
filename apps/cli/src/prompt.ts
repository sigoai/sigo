import { confirm, isCancel } from "@clack/prompts";

import { CliFailure } from "./output.ts";

export async function confirmChange(yes: boolean, message: string, command: string): Promise<void> {
  if (yes) return;
  const next = `${command} --yes`;
  if (!process.stdin.isTTY || !process.stderr.isTTY)
    throw new CliFailure("usage", "This operation requires confirmation.", next);
  const answer = await confirm({ message, initialValue: false, output: process.stderr });
  if (isCancel(answer) || !answer) throw new CliFailure("failed", "No changes made.", command);
}
