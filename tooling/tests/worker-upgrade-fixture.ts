import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  realpathSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { compiledSigo } from "./host-daemon-fixture.ts";

/** Default Rust Host daemon state directory name under `$HOME` (`crates/sigo-daemon/src/paths.rs`). */
export const RUST_STATE_DIR_NAME = ".sigo-host";

/** Resolve the Rust Host daemon state directory, honoring `SIGO_STATE_DIR` when set. */
export function rustStateDir(
  home: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const explicit = env.SIGO_STATE_DIR?.trim();
  return explicit || join(home, RUST_STATE_DIR_NAME);
}

/** Resolve the Rust Host daemon runtime store directory, honoring `SIGO_RUNTIME_DIR` when set. */
export function rustRuntimeStoreDir(
  home: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const explicit = env.SIGO_RUNTIME_DIR?.trim();
  return explicit || join(home, RUST_STATE_DIR_NAME, "runtime");
}

/** Resolve the currently active staged release executable inside the Rust runtime store. */
export function stagedReleaseBinary(
  home: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  return realpathSync(join(rustRuntimeStoreDir(home, env), "current", "sigo"));
}

/**
 * Model the immutable Rust runtime store directory (`<home>/.sigo-host/runtime`, or `SIGO_RUNTIME_DIR`)
 * published by the installer, atomically updating `current -> versions/<version>`.
 *
 * Returns the resolved path to the staged `sigo` executable.
 */
export function stageWorkerRelease(
  home: string,
  version: string,
  healthy = true,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const runtime = rustRuntimeStoreDir(home, env);
  const release = join(runtime, "versions", version);
  mkdirSync(release, { recursive: true, mode: 0o700 });
  const binary = join(release, "sigo");
  if (healthy) {
    copyFileSync(compiledSigo(), binary);
  } else {
    writeFileSync(binary, "#!/bin/sh\nexit 23\n");
  }
  chmodSync(binary, 0o700);
  const pending = join(runtime, "next");
  symlinkSync(join("versions", version), pending);
  renameSync(pending, join(runtime, "current"));
  return realpathSync(binary);
}

export function activeWorkerPids(
  log: string,
  role: "Access" | "Runtime" | "Streams" | "Relay" | "Replica",
): number[] {
  const matches = log.matchAll(
    /(Access|Runtime|Streams|Relay|Replica) (?:worker|process) active \(pid (\d+)\)\.?/g,
  );
  return Array.from(matches).flatMap((match) => (match[1] === role ? [Number(match[2])] : []));
}
