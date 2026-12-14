// Build renderer wasm: cargo compiles wasm32-unknown-unknown (release), and wasm-bindgen generates `--target web` glue into wasm/,
// which the Worker imports via `#wasm` in package.json.
//
// When cargo, the wasm32 target, or wasm-bindgen is missing locally, write placeholder glue: `init` rejects immediately and the Worker reports renderer unavailable,
// while the existing renderer continues to work even when the feature flag is enabled. On CI, missing toolchain fails immediately so the gate actually builds it.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  WASM_TARGET,
  ensureWasmBindgen,
  hasCargo,
  hasWasmTarget,
  packageRoot,
  workspaceRoot,
} from "./toolchain.ts";

const out = join(packageRoot, "wasm");

function writeStub(reason: string) {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  writeFileSync(
    join(out, "sigo_terminal_renderer.js"),
    [
      `// 占位：构建时${reason}，渲染器不可用（scripts/build.ts）。`,
      `export default async function init() {`,
      `  throw new Error(${JSON.stringify(`渲染器 wasm 未构建：${reason}`)});`,
      `}`,
      `export class WebRenderer {`,
      `  static create() {`,
      `    throw new Error("渲染器 wasm 未构建");`,
      `  }`,
      `}`,
      ``,
    ].join("\n"),
  );
  console.error(`${reason}：写入占位 wasm 胶水，终端渲染器不可用（终端照常用现有渲染器）。`);
}

const ci = process.env.CI !== undefined;
const missing = [!hasCargo() && "cargo", hasCargo() && !hasWasmTarget() && WASM_TARGET].filter(
  Boolean,
);
if (missing.length) {
  if (ci) throw new Error(`CI 需要 ${missing.join("、")} 才能构建终端渲染器。`);
  writeStub(`未找到 ${missing.join("、")}`);
  process.exit(0);
}

const bindgen = ensureWasmBindgen();
if (!bindgen) {
  if (ci) throw new Error("CI 装不上 wasm-bindgen-cli，无法构建终端渲染器。");
  writeStub("装不上 wasm-bindgen-cli");
  process.exit(0);
}

execFileSync(
  "cargo",
  ["build", "--release", "--locked", "--target", WASM_TARGET, "-p", "sigo-terminal-renderer"],
  { cwd: workspaceRoot, stdio: "inherit" },
);
rmSync(out, { recursive: true, force: true });
execFileSync(
  bindgen,
  [
    "--target",
    "web",
    "--no-typescript",
    "--out-dir",
    out,
    join(workspaceRoot, "target", WASM_TARGET, "release", "sigo_terminal_renderer.wasm"),
  ],
  { stdio: "inherit" },
);
console.error(`终端渲染器 → ${out}`);
