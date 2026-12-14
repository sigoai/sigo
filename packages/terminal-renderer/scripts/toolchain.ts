// Toolchain for renderer wasm build: cargo, wasm32-unknown-unknown target, and wasm-bindgen matching Cargo.lock.
// Used only in build and Rust quality gate scripts, not at runtime. Skips with a message locally when missing (renderer unavailable); always fails on CI.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Package root directory (`packages/terminal-renderer`). */
export const packageRoot: string = fileURLToPath(new URL("..", import.meta.url));

/** Repository and Cargo workspace root directory. */
export const workspaceRoot: string = fileURLToPath(new URL("../../..", import.meta.url));

export const WASM_TARGET = "wasm32-unknown-unknown";

function output(command: string, args: readonly string[]): string | undefined {
  try {
    return execFileSync(command, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return undefined;
  }
}

/** Returns true when cargo is available. */
export function hasCargo(): boolean {
  return output("cargo", ["--version"]) !== undefined;
}

/** Whether the current toolchain has the wasm32-unknown-unknown standard library installed (checks sysroot directly without rustup). */
export function hasWasmTarget(): boolean {
  const sysroot = output("rustc", ["--print", "sysroot"]);
  return sysroot !== undefined && existsSync(join(sysroot, "lib", "rustlib", WASM_TARGET));
}

/** Locked wasm-bindgen version in Cargo.lock: the CLI must match verbatim, otherwise generated glue and wasm will mismatch. */
export function wasmBindgenVersion(root: string = workspaceRoot): string {
  const lock = readFileSync(join(root, "Cargo.lock"), "utf8").replaceAll("\r\n", "\n");
  const match = /\[\[package\]\]\nname = "wasm-bindgen"\nversion = "([^"]+)"/.exec(lock);
  if (!match?.[1]) throw new Error("wasm-bindgen not found in Cargo.lock");
  return match[1];
}

function cacheRoot(): string {
  const xdg = process.env.XDG_CACHE_HOME;
  return join(xdg && xdg !== "" ? xdg : join(homedir(), ".cache"), "sigo");
}

function bindgenMatches(command: string, version: string): boolean {
  return output(command, ["--version"]) === `wasm-bindgen ${version}`;
}

/**
 * Finds wasm-bindgen matching the locked version: `WASM_BINDGEN` -> cache (`~/.cache/sigo/wasm-bindgen/<version>`) -> PATH.
 * If none is found, installs into cache via cargo (~2 minutes on first run); returns undefined if installation fails.
 */
export function ensureWasmBindgen(version: string = wasmBindgenVersion()): string | undefined {
  const root = join(cacheRoot(), "wasm-bindgen", version);
  const cached = join(
    root,
    "bin",
    process.platform === "win32" ? "wasm-bindgen.exe" : "wasm-bindgen",
  );
  for (const candidate of [process.env.WASM_BINDGEN, cached, "wasm-bindgen"]) {
    if (candidate && bindgenMatches(candidate, version)) return candidate;
  }
  console.error(`安装 wasm-bindgen-cli ${version} 到 ${root}（首次构建，约两分钟）`);
  try {
    execFileSync(
      "cargo",
      ["install", "wasm-bindgen-cli", "--version", version, "--locked", "--root", root],
      { stdio: "inherit" },
    );
  } catch {
    return undefined;
  }
  return bindgenMatches(cached, version) ? cached : undefined;
}
