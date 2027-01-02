// How `pnpm release:local` runs its child processes: without credentials, in groups, each with its own log.
import { spawn } from "node:child_process";
import { closeSync, openSync, readFileSync } from "node:fs";
import process from "node:process";

const FAILURE_LINES = 40;

/** A release has to come out the same whatever the shell of the person has set, and no check sees a secret. */
export function cleanEnvironment(env) {
  const local =
    /^(?:SIGO|HC|CSC|APPLE|VITE|VITEST|CLOUDFLARE|CF|WRANGLER|TURBO|GITHUB|AWS|R2|RELEASE|GHOSTTY)_|^(?:CI|NODE_ENV|NODE_OPTIONS)$/;
  return Object.fromEntries(Object.entries(env).filter(([name]) => !local.test(name)));
}

export const releaseId = (now) =>
  `local-${now.toISOString().slice(0, 19).replaceAll(/[-:]/g, "").replace("T", "-")}`;

/** The last value that a release script wrote to its GITHUB_OUTPUT file under `name`. */
export function readOutput(text, name) {
  const line = text.split("\n").findLast((entry) => entry.startsWith(`${name}=`));
  if (line === undefined) throw new Error(`The release script gave no ${name}.`);
  return line.slice(name.length + 1);
}

export const duration = (ms) =>
  ms < 60_000
    ? `${Math.round(ms / 1000)}s`
    : `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;

function stop(child) {
  try {
    // The group, because pnpm and turbo do not pass a signal on to what they started.
    process.kill(-child.pid, "SIGTERM");
  } catch {
    // It ended by itself in the meantime.
  }
}

/**
 * @typedef {{ name: string, log: string, cwd: string, steps: { command: string[], env?: object }[] }} Chain
 *
 * Runs `use` with a function that runs named chains of steps side by side. The first failure stops every
 * chain that still runs, and only the end of its log reaches the terminal.
 * @param {{ env: object, log?: (line: string) => void }} options
 * @param {(run: (chains: Chain[]) => Promise<void>) => Promise<void>} use
 */
export async function withChains({ env, log = console.log }, use) {
  const running = new Set();
  let failure;
  const abort = (error) => {
    failure ??= error;
    for (const child of running) stop(child);
  };
  const interrupt = () => abort(new Error("Stopped. Nothing was deployed."));

  const runStep = ({ command, env: extra }, chain, output) =>
    new Promise((done) => {
      const child = spawn(command[0], command.slice(1), {
        cwd: chain.cwd,
        env: { ...env, ...extra },
        stdio: ["ignore", output, output],
        detached: true,
      });
      running.add(child);
      child.once("error", (error) => {
        running.delete(child);
        abort(error);
        done();
      });
      child.once("close", (status) => {
        running.delete(child);
        if (status !== 0 && !failure) {
          const end = readFileSync(chain.log, "utf8").trimEnd().split("\n").slice(-FAILURE_LINES);
          abort(new Error(`${end.join("\n")}\n\n${chain.name} failed. Full log: ${chain.log}`));
        }
        done();
      });
    });

  const runChain = async (chain) => {
    const started = Date.now();
    const output = openSync(chain.log, "w");
    try {
      for (const step of chain.steps) {
        if (failure) return;
        await runStep(step, chain, output);
      }
    } finally {
      closeSync(output);
    }
    if (!failure) log(`  ${chain.name.padEnd(20)}${duration(Date.now() - started)}`);
  };

  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  try {
    await use(async (chains) => {
      await Promise.all(chains.map(runChain));
      if (failure) throw failure;
    });
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
  }
}

function keepGoing() {
  console.log("\nA deployment is running and cannot stop halfway. Waiting for it to finish.");
}

/** Runs a deployment to its end: an interrupted one leaves an environment between two releases. */
export function runUninterrupted([command, ...args], { cwd, env }) {
  process.on("SIGINT", keepGoing);
  process.on("SIGTERM", keepGoing);
  return new Promise((done, fail) => {
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: ["ignore", "inherit", "inherit"],
      detached: true,
    });
    child.once("error", fail);
    child.once("close", (status) =>
      status === 0 ? done() : fail(new Error(`The release command failed (exit ${status}).`)),
    );
  }).finally(() => {
    process.off("SIGINT", keepGoing);
    process.off("SIGTERM", keepGoing);
  });
}
