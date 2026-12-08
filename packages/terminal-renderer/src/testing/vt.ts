// Wasm libghostty-vt (@sigo/terminal-vt) for browser tests: compiled once and shared across the test file.
import wasmUrl from "@sigo/terminal-vt/ghostty-vt.wasm?url";
import { createVtRuntime, type VtRuntime } from "@sigo/terminal-vt/vt";

interface Vt {
  readonly runtime: VtRuntime;
}

let loaded: Promise<Vt> | undefined;

/** Compile the bundled wasm and create a runtime for test terminals. */
export function loadVt(): Promise<Vt> {
  loaded ??= (async () => {
    const response = await fetch(wasmUrl);
    if (!response.ok) throw new Error(`取不到 ghostty-vt.wasm：${response.status}`);
    const module = await WebAssembly.compile(await response.arrayBuffer());
    return { runtime: await createVtRuntime(module) };
  })();
  return loaded;
}
