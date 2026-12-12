declare module "bun:ffi" {
  export function ptr(value: ArrayBufferView): number;
  export function dlopen<const S extends Record<string, { args: string[]; returns: string }>>(
    path: string,
    signatures: S,
  ): { symbols: { [K in keyof S]: (...args: number[]) => number }; close: () => void };
}
