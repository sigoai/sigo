// Build wasm libghostty-vt to dist/ghostty-vt.wasm (SIGO-283, ADR-0028).
//
// With Zig 0.16 installed: download (and cache) the pinned Ghostty source, apply the search patch, wire zig/sigo_vt.zig, compile wasm with ReleaseSmall,
// and verify sha256 matches wasm.json (same inputs must produce identical bytes, checked in CI for reproducibility).
// Without Zig (or with SIGO_TERMINAL_VT_PREBUILT=1): download the release artifact per wasm.json and verify sha256; report engine unavailable if missing.
// In CI, missing Zig, stale manifest, or digest mismatch all fail immediately.
//
// `--update`: write current build inputs and artifact digest back to wasm.json (after modifying sigo_vt.zig, patches, or pinned commit).
// `--asset <dir>`: save an extra release artifact `<dir>/ghostty-vt.wasm` and print sha256 (used by release workflow).
import { join, resolve } from "node:path";

import {
  fetchPrebuild,
  publish,
  readManifest,
  staleReason,
  verifyWasm,
  writeManifest,
} from "./artifact.ts";
import {
  buildInputs,
  compileWasm,
  findZig,
  packageRoot,
  prepareSource,
  sha256,
} from "./toolchain.ts";

const output = join(packageRoot, "dist", "ghostty-vt.wasm");
const inputs = buildInputs();
const manifest = readManifest(packageRoot);
const update = process.argv.includes("--update");
const ci = process.env.CI !== undefined && process.env.CI !== "";
const preferPrebuilt = process.env.SIGO_TERMINAL_VT_PREBUILT === "1";
const zig = preferPrebuilt ? undefined : findZig();

if (!zig) {
  if (ci && !preferPrebuilt) throw new Error("CI 需要 Zig 0.16 才能构建 wasm 版 libghostty-vt。");
  const base = process.env.SIGO_TERMINAL_VT_PREBUILD_BASE;
  const result = await fetchPrebuild(packageRoot, manifest, inputs, base);
  if (result.kind === "missing") {
    const message = `未找到 Zig 0.16，且拿不到预编译 wasm（${result.reason}）：本地终端引擎不可用。`;
    if (ci) throw new Error(message);
    console.error(message);
    process.exit(0);
  }
  publish(result.bytes, output);
  console.error(
    `使用预编译 wasm ${manifest.release}（${result.kind === "downloaded" ? "刚下载" : "缓存"}）→ ${output}`,
  );
  process.exit(0);
}

const bytes = compileWasm(zig, await prepareSource(inputs));
const invalid = verifyWasm(bytes);
if (invalid) throw new Error(`wasm 产物校验失败：${invalid}`);
const digest = sha256(bytes);

if (update) {
  writeManifest(packageRoot, { ...manifest, ...inputs, sha256: digest });
  console.error(`wasm.json 已更新：${digest}`);
} else {
  const stale = staleReason(manifest, inputs);
  const problem = stale
    ? `${stale}；改了输入后运行 node scripts/build.ts --update`
    : digest !== manifest.sha256
      ? `同一输入编出的 wasm 摘要 ${digest} 与 wasm.json 的 ${manifest.sha256} 不一致（构建不可复现）`
      : undefined;
  if (problem) {
    if (ci) throw new Error(problem);
    console.error(`警告：${problem}。本地继续使用刚编出的 wasm。`);
  }
}
publish(bytes, output);
console.error(
  `wasm 版 libghostty-vt（${(bytes.byteLength / 1024).toFixed(0)} KiB，${digest}）→ ${output}`,
);

const assetFlag = process.argv.indexOf("--asset");
if (assetFlag !== -1) {
  const asset = join(resolve(process.argv[assetFlag + 1] ?? "wasm-assets"), "ghostty-vt.wasm");
  publish(bytes, asset);
  console.log(`${digest}  ghostty-vt.wasm`);
}
