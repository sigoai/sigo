import { spawn } from "node:child_process";
import { once } from "node:events";
import { styleText } from "node:util";

import { exitCodes } from "./codes.ts";
import type { CliError, CliOutput, CliResult } from "./contract.ts";

export class CliFailure extends Error {
  readonly error: CliError;

  constructor(code: CliError["code"], message: string, next: string, requestId?: string) {
    super(message);
    this.error = { code, message, next, ...(requestId !== undefined && { requestId }) };
  }
}

async function page(text: string): Promise<void> {
  const { stdin, stdout, stderr, env } = process;
  const pager = env.PAGER ?? "less";
  if (!stdin.isTTY || !stdout.isTTY || !pager || text.split("\n").length <= stdout.rows) {
    stdout.write(text);
    return;
  }
  const child = spawn(pager, { shell: true, stdio: ["pipe", stdout, stderr] });
  child.stdin.on("error", () => undefined);
  child.stdin.end(text);
  const [code] = await once(child, "exit").catch(() => [1]);
  if (code !== 0) stdout.write(text);
}

export class CliOutputWriter {
  readonly json: boolean;

  constructor(json: boolean) {
    this.json = json;
  }

  record(record: CliOutput): void {
    process.stdout.write(`${JSON.stringify(record)}\n`);
  }

  async result(result: CliResult, text = "", paginate = false): Promise<void> {
    if (this.json) this.record({ schemaVersion: 1, ...result });
    else if (text && paginate) await page(`${text.trimEnd()}\n`);
    else if (text) process.stdout.write(`${text}\n`);
  }

  async exact(result: CliResult, text: string): Promise<void> {
    if (this.json) this.record({ schemaVersion: 1, ...result });
    else if (text) await page(text);
  }

  progress(message: string): void {
    process.stderr.write(`${message}\n`);
  }

  failure(error: CliError): number {
    if (this.json) this.record({ schemaVersion: 1, type: "error", error });
    else {
      const message =
        process.stderr.isTTY && process.env.NO_COLOR === undefined
          ? styleText("red", error.message, { stream: process.stderr })
          : error.message;
      this.progress(`${message}\nNext: ${error.next}`);
    }
    return exitCodes[error.code];
  }
}
