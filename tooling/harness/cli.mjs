#!/usr/bin/env node
// Environment capability checker CLI for Sigo verification workflows (SIGO-559).
// Usage: pnpm harness status [--json]
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import {
  CAPABILITY_NAMES,
  createBuiltInProbes,
  createDefaultSystem,
  errorMessage,
  FALLBACK_REMEDIES,
} from "./probes.mjs";

const DEFAULT_TIMEOUT_MS = 3000;
const USAGE = "Usage: harness status [--json]";

function parseArgs(argv) {
  const args = argv.filter((arg) => arg !== "--");
  if (args[0] !== "status") return { error: USAGE };
  let json = false;
  for (const arg of args.slice(1)) {
    if (arg === "--json") json = true;
    else return { error: `Unknown argument: ${arg}\n${USAGE}` };
  }
  return { command: "status", json };
}

async function runProbeWithTimeout(name, probe, timeoutMs) {
  const controller = new AbortController();
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error(`Probe timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });

  try {
    const result = await Promise.race([
      Promise.resolve().then(() => probe(controller.signal)),
      timeoutPromise,
    ]);
    return {
      available: Boolean(result.available),
      detail: String(result.detail ?? ""),
      remedy: result.available ? null : (result.remedy ?? FALLBACK_REMEDIES[name]),
    };
  } catch (error) {
    return {
      available: false,
      detail: errorMessage(error),
      remedy: FALLBACK_REMEDIES[name],
    };
  } finally {
    clearTimeout(timer);
  }
}

function formatHumanReport(capabilities) {
  const lines = ["Harness capabilities:"];
  for (const name of CAPABILITY_NAMES) {
    const item = capabilities[name];
    const badge = item.available ? "[ok]" : "[unavailable]";
    lines.push(`  ${badge} ${name}: ${item.detail}`);
    if (!item.available && item.remedy) {
      lines.push(`    remedy: ${item.remedy}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

export async function main(
  argv,
  { probes = {}, system, timeoutMs = DEFAULT_TIMEOUT_MS, out, err } = {},
) {
  const write = out ?? ((text) => process.stdout.write(text));
  const warn = err ?? ((text) => process.stderr.write(text));
  const parsed = parseArgs(argv);
  if (parsed.error) {
    warn(`${parsed.error}\n`);
    return 2;
  }

  const runtimeSystem = system ? { ...createDefaultSystem(), ...system } : createDefaultSystem();
  const builtInProbes = createBuiltInProbes(runtimeSystem);

  const entries = await Promise.all(
    CAPABILITY_NAMES.map(async (name) => {
      const probe = probes[name] ?? builtInProbes[name];
      const result = await runProbeWithTimeout(name, probe, timeoutMs);
      return [name, result];
    }),
  );

  const capabilities = Object.fromEntries(entries);
  if (parsed.json) {
    write(`${JSON.stringify({ capabilities }, null, 2)}\n`);
  } else {
    write(formatHumanReport(capabilities));
  }
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  process.exitCode = await main(process.argv.slice(2));
}
