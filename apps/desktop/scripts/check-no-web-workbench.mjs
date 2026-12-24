// The Desktop package must not contain the Web workbench (ADR-0098): Desktop draws terminals natively,
// so its chunks and wasm would only add download size. Packaging and bundle verification run
// `node check-no-web-workbench.mjs <Sigo.app>`; it reads files only and works on every platform.
import { closeSync, openSync, readFileSync, readSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import process from "node:process";

const WASM_MAGIC = Buffer.from("\0asm", "latin1");
/** Vite manifest keys are source paths relative to apps/web. */
const WORKBENCH_SOURCE = /(?:^|\/)src\/features\/workbench\/|(?:^|\/)packages\/terminal-engine\//;
/** An error message in packages/terminal-engine/src/bindings.ts; it survives minification. */
export const ENGINE_MARKER = "The Sigo Web terminal engine did not load.";

function isWasm(path) {
  if (path.endsWith(".wasm")) return true;
  const head = Buffer.alloc(WASM_MAGIC.length);
  const file = openSync(path, "r");
  try {
    return readSync(file, head) === head.length && head.equals(WASM_MAGIC);
  } finally {
    closeSync(file);
  }
}

/** What each file under `root` contains of the Web workbench, as `path: reason` lines. */
export function findWebWorkbench(root) {
  const found = [];
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const name = relative(root, path);
    if (isWasm(path)) {
      found.push(`${name}: wasm module`);
    } else if (/\.m?js$/.test(name)) {
      if (readFileSync(path, "utf8").includes(ENGINE_MARKER))
        found.push(`${name}: Web terminal engine`);
    } else if (name.endsWith(join(".vite", "manifest.json"))) {
      for (const source of Object.keys(JSON.parse(readFileSync(path, "utf8"))))
        if (WORKBENCH_SOURCE.test(source)) found.push(`${name}: chunk ${source}`);
    }
  }
  return found.toSorted();
}

export function assertNoWebWorkbench(root) {
  const found = findWebWorkbench(root);
  if (found.length > 0)
    throw new Error(
      `The Desktop package contains Web workbench code (ADR-0098). Package a Web build without it:\n  ${found.join("\n  ")}`,
    );
}

if (import.meta.main) {
  const root = process.argv[2];
  if (!root) {
    console.error("Usage: node check-no-web-workbench.mjs <Sigo.app>");
    process.exit(2);
  }
  try {
    assertNoWebWorkbench(root);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
