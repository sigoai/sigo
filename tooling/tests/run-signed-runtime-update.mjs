import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

if (!process.env.SIGO_TEST_HC)
  throw new Error("Run this fixture with SIGO_TEST_HC set to the isolated core executable.");

const cwd = fileURLToPath(new URL("../..", import.meta.url));
let running;

async function run(command, args, env) {
  const child = spawn(command, args, { cwd, env, stdio: "inherit" });
  running = child;
  try {
    const [code, signal] = await once(child, "exit");
    if (code !== 0) throw new Error(`${command} ${args.join(" ")} failed (${code ?? signal}).`);
  } finally {
    running = undefined;
  }
}

const stop = () => running?.kill();
process.once("SIGINT", stop);
process.once("SIGTERM", stop);

try {
  let rustCli = process.env.SIGO_TEST_CLI;
  if (!rustCli) {
    await run("cargo", ["build", "--release", "-p", "sigo"], process.env);
    rustCli = join(cwd, "target", "release", "sigo");
  }
  if (!existsSync(rustCli)) {
    throw new Error(`Rust sigo binary not found at ${rustCli}`);
  }

  await run(
    "pnpm",
    [
      "exec",
      "playwright",
      "test",
      "--config",
      "tooling/tests/playwright.config.ts",
      "--project=web",
      "--workers=1",
      "tooling/tests/rust-signed-update.spec.ts",
    ],
    {
      ...process.env,
      SIGO_TEST_CLI: rustCli,
    },
  );
} finally {
  process.removeListener("SIGINT", stop);
  process.removeListener("SIGTERM", stop);
}
