// Wasm export binding: verify memory and expected function exports exist, then expose them with the caller's shape. Shared by the parser worker and main-thread encoders.

/** Verify `raw` exports `memory` and every function in `functions`, returning the same object typed as `T`. */
export function bindWasmExports<T extends { readonly memory: WebAssembly.Memory }>(
  raw: WebAssembly.Exports,
  functions: readonly (keyof T & string)[],
): T {
  if (!(raw["memory"] instanceof WebAssembly.Memory))
    throw new Error("wasm module is missing the memory export.");
  for (const name of functions)
    if (typeof raw[name] !== "function")
      throw new Error(
        `wasm module is missing export ${name} (is this a Sigo build of libghostty-vt?).`,
      );
  // All exports were verified above to exist and be functions; wasm exports have no runtime signature, so we rely on this contract.
  return raw as unknown as T;
}
