import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { readManifest, staleReason, verifyWasm } from "../scripts/artifact.ts";
import { buildInputsSha256 } from "../scripts/toolchain.ts";
import { loadVtModule, vtWasmPath } from "./node.ts";
import { bindWasmExports } from "./wasm-exports.ts";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

interface Fake {
  readonly memory: WebAssembly.Memory;
  add(a: number, b: number): number;
}

describe("wasm 导出绑定", () => {
  const memory = new WebAssembly.Memory({ initial: 1 });

  it("memory 与列出的函数都在时原样返回导出对象", () => {
    const raw = { memory, add: (a: number, b: number) => a + b };
    const bound = bindWasmExports<Fake>(raw, ["add"]);
    expect(bound.add(2, 3)).toBe(5);
    expect(bound.memory).toBe(memory);
  });

  it("缺 memory 时报错", () => {
    expect(() => bindWasmExports<Fake>({ add: () => 0 }, ["add"])).toThrow("memory");
  });

  it("缺函数或导出不是函数时报出导出名", () => {
    expect(() => bindWasmExports<Fake>({ memory }, ["add"])).toThrow("add");
    expect(() => bindWasmExports<Fake>({ memory, add: memory }, ["add"])).toThrow("add");
  });

  it.runIf(vtWasmPath() !== undefined || process.env.CI !== undefined)(
    "verifies ghostty-vt.wasm exports, zero host imports, and manifest digest parity",
    async () => {
      const wasmPath = vtWasmPath();
      if (!wasmPath) throw new Error("Missing ghostty-vt.wasm");
      const bytes = readFileSync(wasmPath);
      expect(verifyWasm(bytes)).toBeUndefined();

      const module = await loadVtModule();
      expect(WebAssembly.Module.imports(module)).toEqual([]);
      const exportNames = new Set(WebAssembly.Module.exports(module).map((e) => e.name));
      for (const required of [
        "memory",
        "sigo_vt_new",
        "sigo_vt_free",
        "sigo_vt_set_scrollback",
        "sigo_vt_has_history_state",
        "sigo_vt_capture",
        "sigo_vt_history",
        "sigo_vt_search",
        "sigo_ghostty_search_set_case_sensitive_needle_v1",
      ]) {
        expect(exportNames.has(required)).toBe(true);
      }

      const manifest = readManifest(packageRoot);
      const inputs = buildInputsSha256();
      expect(staleReason(manifest, inputs)).toBeUndefined();
      expect(sha256(bytes)).toBe(manifest.sha256);
    },
  );
});
