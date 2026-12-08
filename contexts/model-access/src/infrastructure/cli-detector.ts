import { execFile } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";

import {
  brainAdapterForCliKind,
  type CliSubscriptionKind,
  type DetectedCliAgent,
} from "../contract.ts";

const execFileAsync = promisify(execFile);

/** Testable probe port for detecting installed coding CLI agents on the host computer. */
export interface CliProbePort {
  which(binary: string): Promise<string | undefined>;
  version(executablePath: string): Promise<string | undefined>;
}

interface CliSpec {
  readonly id: CliSubscriptionKind;
  readonly displayName: string;
  readonly binaries: readonly string[];
  readonly defaultCommand: string;
}

const CLI_SPECS: readonly CliSpec[] = [
  {
    id: "claude-code",
    displayName: "Claude Code",
    binaries: ["claude"],
    defaultCommand: "claude",
  },
  {
    id: "codex",
    displayName: "Codex",
    binaries: ["codex"],
    defaultCommand: "codex",
  },
  {
    id: "antigravity",
    displayName: "Antigravity",
    binaries: ["antigravity", "agy"],
    defaultCommand: "agy",
  },
];

function findExecutableOnPath(binary: string, pathEnv: string): string | undefined {
  const dirs = pathEnv.split(delimiter).filter((dir) => dir.length > 0);
  for (const dir of dirs) {
    const candidate = join(dir, binary);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Candidate not present or not executable; keep searching PATH.
    }
  }
  return undefined;
}

/** Create the default host PATH + `--version` CLI probe port. */
export function createSystemCliProbe(pathEnv: string = process.env.PATH ?? ""): CliProbePort {
  return {
    async which(binary: string): Promise<string | undefined> {
      return findExecutableOnPath(binary, pathEnv);
    },
    async version(executablePath: string): Promise<string | undefined> {
      try {
        const { stdout, stderr } = await execFileAsync(executablePath, ["--version"], {
          timeout: 3_000,
          maxBuffer: 16_384,
        });
        const firstLine = (stdout || stderr).trim().split(/\r?\n/)[0]?.trim();
        return firstLine ? firstLine.slice(0, 120) : undefined;
      } catch {
        // Version probe is best-effort; binary existence on PATH still counts as detected.
        return undefined;
      }
    },
  };
}

export interface DetectCliAgentsOptions {
  readonly probe?: CliProbePort | undefined;
  readonly now?: (() => number) | undefined;
}

/**
 * Detect installed personal subscription coding CLIs (`claude`, `codex`, `antigravity` / `agy`)
 * without launching interactive shells.
 */
export async function detectInstalledCliAgents(
  options: DetectCliAgentsOptions = {},
): Promise<DetectedCliAgent[]> {
  const probe = options.probe ?? createSystemCliProbe();
  const timestamp = (options.now ?? (() => Date.now()))();

  const results: DetectedCliAgent[] = [];
  for (const spec of CLI_SPECS) {
    let matchedBinary = spec.binaries[0]!;
    let executablePath: string | undefined;
    for (const candidate of spec.binaries) {
      const found = await probe.which(candidate);
      if (found) {
        matchedBinary = candidate;
        executablePath = found;
        break;
      }
    }
    const version = executablePath ? await probe.version(executablePath) : undefined;
    results.push({
      id: spec.id,
      binary: matchedBinary,
      displayName: spec.displayName,
      detected: executablePath !== undefined,
      ...(executablePath !== undefined && { executablePath }),
      ...(version !== undefined && { version }),
      brainAdapterKind: brainAdapterForCliKind(spec.id),
      codingRunCommand: matchedBinary || spec.defaultCommand,
      updatedAt: timestamp,
    });
  }
  return results;
}
