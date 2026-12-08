// Browser test wasm libghostty-vt (@sigo/terminal-vt): compiled once and shared across the test file with one runtime and input encoders.
import wasmUrl from "@sigo/terminal-vt/ghostty-vt.wasm?url";
import { createInputEncoders, type InputEncoders } from "@sigo/terminal-vt/input";
import { createVtRuntime, type VtRuntime } from "@sigo/terminal-vt/vt";

interface Vt {
  readonly runtime: VtRuntime;
  readonly encoders: InputEncoders;
}

let loaded: Promise<Vt> | undefined;

/** Compile the bundled wasm and create one runtime (attached to the test terminal) plus main-thread input encoders. */
export function loadVt(): Promise<Vt> {
  loaded ??= (async () => {
    const response = await fetch(wasmUrl);
    if (!response.ok) throw new Error(`Failed to fetch ghostty-vt.wasm: ${response.status}`);
    const module = await WebAssembly.compile(await response.arrayBuffer());
    return { runtime: await createVtRuntime(module), encoders: await createInputEncoders(module) };
  })();
  return loaded;
}
