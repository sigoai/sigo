// wasm artifact manifest (wasm.json) and prebuilt download. Used only in build scripts, never at runtime.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { sha256 } from "../src/ghostty-toolchain.ts";

/**
 * wasm.json: wasm digest for a release (GitHub Release tag) and the build input identity used to compile it.
 * Produced and published by `.github/workflows/terminal-vt-wasm.yml`; updated locally via `node scripts/build.ts --update`.
 */
export interface WasmManifest {
  readonly buildInputsSha256: string;
  readonly release: string;
  readonly sha256: string;
}

const HEX64 = /^[0-9a-f]{64}$/;

export function readManifest(root: string): WasmManifest {
  const raw: unknown = JSON.parse(readFileSync(join(root, "wasm.json"), "utf8"));
  if (
    typeof raw !== "object" ||
    raw === null ||
    !("release" in raw && typeof raw.release === "string") ||
    !(
      "buildInputsSha256" in raw &&
      typeof raw.buildInputsSha256 === "string" &&
      HEX64.test(raw.buildInputsSha256)
    ) ||
    !("sha256" in raw && typeof raw.sha256 === "string" && HEX64.test(raw.sha256))
  ) {
    throw new Error(
      "wasm.json requires the release tag and SHA-256 digests for the build inputs and artifact.",
    );
  }
  return {
    release: raw.release,
    buildInputsSha256: raw.buildInputsSha256,
    sha256: raw.sha256,
  };
}

export function writeManifest(root: string, manifest: WasmManifest): void {
  writeFileSync(join(root, "wasm.json"), `${JSON.stringify(manifest, null, 2)}\n`);
}

/** Return the reason if manifest build inputs do not match the current source. */
export function staleReason(manifest: WasmManifest, inputsSha256: string): string | undefined {
  if (manifest.buildInputsSha256 !== inputsSha256)
    return "The wasm.json build input digest differs from the current source, Zig version, or patches.";
  return undefined;
}

/** Artifact must export Sigo extension and search patch symbols and require no imports (parser worker provides no host functions). */
export function verifyWasm(bytes: Uint8Array): string | undefined {
  let module: WebAssembly.Module;
  try {
    module = new WebAssembly.Module(new Uint8Array(bytes));
  } catch (error) {
    return `不是有效的 wasm：${error instanceof Error ? error.message : String(error)}`;
  }
  const exports = new Set(WebAssembly.Module.exports(module).map((entry) => entry.name));
  for (const name of [
    "memory",
    "sigo_vt_new",
    "sigo_vt_set_scrollback",
    "sigo_vt_capture",
    "sigo_vt_has_history_state",
    "sigo_vt_history",
    "sigo_vt_search",
    "sigo_ghostty_search_set_case_sensitive_needle_v1",
  ])
    if (!exports.has(name)) return `缺少导出 ${name}`;
  if (WebAssembly.Module.imports(module).length > 0) return "wasm 不应有导入";
  return undefined;
}

/** Atomic write: write to a temporary file then rename. */
export function publish(bytes: Uint8Array, destination: string): void {
  const parent = dirname(destination);
  mkdirSync(parent, { recursive: true });
  const staging = mkdtempSync(join(parent, ".vt-"));
  try {
    const file = join(staging, "ghostty-vt.wasm");
    writeFileSync(file, bytes);
    renameSync(file, destination);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

/** Default release location: repository GitHub Releases at `<base>/<release>/ghostty-vt.wasm`. */
export const DEFAULT_PREBUILD_BASE = "https://github.com/sigoai/sigo/releases/download";

export type PrebuildResult =
  | { readonly kind: "cached" | "downloaded"; readonly bytes: Uint8Array }
  | { readonly kind: "missing"; readonly reason: string };

/** Fetch prebuilt wasm per manifest: use cache if digest matches, otherwise download and verify sha256. `base` can be an http(s) URL or local directory. */
export async function fetchPrebuild(
  root: string,
  manifest: WasmManifest,
  inputsSha256: string,
  base: string = DEFAULT_PREBUILD_BASE,
): Promise<PrebuildResult> {
  const stale = staleReason(manifest, inputsSha256);
  if (stale) return { kind: "missing", reason: stale };
  const cache = join(root, "prebuilds", "ghostty-vt.wasm");
  if (existsSync(cache)) {
    const bytes = readFileSync(cache);
    if (sha256(bytes) === manifest.sha256) return { kind: "cached", bytes };
  }
  const file = `${manifest.release}/ghostty-vt.wasm`;
  let bytes: Uint8Array;
  try {
    if (/^https?:\/\//.test(base)) {
      const response = await fetch(`${base.replace(/\/$/, "")}/${file}`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      bytes = new Uint8Array(await response.arrayBuffer());
    } else bytes = readFileSync(join(base, file));
  } catch (error) {
    return {
      kind: "missing",
      reason: `下载 ${file} 失败：${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const actual = sha256(bytes);
  if (actual !== manifest.sha256)
    return {
      kind: "missing",
      reason: `${file} 校验和不符：期望 ${manifest.sha256}，实际 ${actual}`,
    };
  const invalid = verifyWasm(bytes);
  if (invalid) return { kind: "missing", reason: invalid };
  publish(bytes, cache);
  return { kind: "downloaded", bytes };
}
