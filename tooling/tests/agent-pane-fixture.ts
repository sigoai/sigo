import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect } from "@playwright/test";
import { z } from "zod";

// Runs a command in a terminal of an isolated `herdr-core`, as a person or as a coding agent would.
// The Host daemon tells the two apart by the terminal, never by what the command says (ADR-0063).

const probe = String.raw`
import json, subprocess, sys, time
mode, output, body, *command = sys.argv[1:]
if mode == 'agent':
    print('\x1b]7501;state=working:app=claude-code\x1b\\', end='', flush=True)
line = sys.stdin.readline()
if line:
    child = subprocess.run(command, input=body, capture_output=True, text=True)
    with open(output, 'w') as f:
        json.dump(dict(code=child.returncode, stdout=child.stdout, stderr=child.stderr), f)
time.sleep(20)
`;

const receiptSchema = z.object({ code: z.number(), stdout: z.string(), stderr: z.string() });
const terminalSchema = z.object({ address: z.string(), reported: z.boolean().optional() });

export function createPaneRunner(options: {
  readonly hc: string;
  /** Holds the receipts, and the core's home in `core`. */
  readonly root: string;
  readonly env: NodeJS.ProcessEnv;
  readonly stateDirectory: string;
}) {
  const { hc, root, env, stateDirectory } = options;
  const callCore = (...args: string[]) =>
    execFileSync(hc, args, {
      cwd: root,
      env: { ...env, HOME: join(root, "core") },
      encoding: "utf8",
      timeout: 10_000,
    });
  return async (mode: "shell" | "agent", input: string, command: string[]) => {
    const receipt = join(root, `receipt-${mode}-${command.length}.json`);
    const { address } = terminalSchema.parse(
      JSON.parse(
        callCore(
          "run",
          "--bg",
          "--no-parent",
          "--no-notify",
          "python3",
          "-u",
          "-c",
          probe,
          mode,
          receipt,
          input,
          "/usr/bin/env",
          `SIGO_STATE_DIR=${stateDirectory}`,
          ...command,
        ),
      ),
    );
    if (mode === "agent")
      await expect
        .poll(() => terminalSchema.parse(JSON.parse(callCore("get", address, "--json"))).reported)
        .toBe(true);
    callCore("keys", address, "enter");
    let result: z.infer<typeof receiptSchema> | undefined;
    await expect
      .poll(() => {
        try {
          result = receiptSchema.parse(JSON.parse(readFileSync(receipt, "utf8")));
          return true;
        } catch {
          return false;
        }
      })
      .toBe(true);
    if (!result) throw new Error("The receipt was not written.");
    return result;
  };
}
