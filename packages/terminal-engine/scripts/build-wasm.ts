// Builds every wasm module of the Web terminal engine into wasm/. Run it as `pnpm build:wasm`, the same
// command CI uses. It needs only Node, pnpm and rustup; Zig, wasm-bindgen and wasm-opt are pinned by
// checksum (tooling/ghostty/ghostty.json, tools.json) and cached under ~/.cache/sigo.
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

import {
  ghosttyCacheRoot,
  hasFile,
  pinnedArchive,
} from "../../../tooling/ghostty/pinned-archive.ts";
import { buildWasmLibVt } from "../../../tooling/ghostty/wasm.ts";
import tools from "../tools.json" with { type: "json" };

const WASM_TARGET = "wasm32-unknown-unknown";
const CRATE = "sigo-web-bindings";
const BINDINGS = "sigo_web_bindings";
const repositoryRoot = fileURLToPath(new URL("../../..", import.meta.url));
const output = fileURLToPath(new URL("../wasm", import.meta.url));

/**
 * What the two compilers emit: LLVM's `generic` wasm CPU, plus SIMD in Ghostty. Every supported
 * browser has them. Stripped modules do not record their features, so wasm-opt has to be told.
 */
const FEATURES = [
  "--enable-bulk-memory",
  "--enable-multivalue",
  "--enable-mutable-globals",
  "--enable-nontrapping-float-to-int",
  "--enable-reference-types",
  "--enable-sign-ext",
  "--enable-simd",
];

/** Release names of the host platform, which differ between the two projects. */
const HOSTS: Readonly<Record<string, { readonly bindgen: string; readonly binaryen: string }>> = {
  "darwin-arm64": { bindgen: "aarch64-apple-darwin", binaryen: "arm64-macos" },
  "darwin-x64": { bindgen: "x86_64-apple-darwin", binaryen: "x86_64-macos" },
  "linux-arm64": { bindgen: "aarch64-unknown-linux-gnu", binaryen: "aarch64-linux" },
  "linux-x64": { bindgen: "x86_64-unknown-linux-musl", binaryen: "x86_64-linux" },
};

function checksum(digests: Readonly<Record<string, string>>, host: string): string {
  const digest = digests[host];
  if (!digest) throw new Error(`tools.json has no checksum for ${host}.`);
  return digest;
}

async function prepareTools(): Promise<{ bindgen: string; wasmOpt: string }> {
  const host = HOSTS[`${process.platform}-${process.arch}`];
  if (!host)
    throw new Error(`The Web engine cannot be built on ${process.platform}-${process.arch}.`);
  const { wasmBindgen, binaryen } = tools;

  // The CLI and the library must be the same version, or the glue does not match the wasm.
  const lock = readFileSync(join(repositoryRoot, "Cargo.lock"), "utf8");
  const locked = /name = "wasm-bindgen"\nversion = "([^"]+)"/.exec(lock)?.[1];
  if (locked !== wasmBindgen.version)
    throw new Error(
      `Cargo.lock has wasm-bindgen ${locked}, but packages/terminal-engine/tools.json pins ${wasmBindgen.version}. Update the pin and its checksums.`,
    );

  const bindgenDigest = checksum(wasmBindgen.sha256, host.bindgen);
  const bindgenRoot = await pinnedArchive({
    name: `wasm-bindgen ${wasmBindgen.version}`,
    directory: join(ghosttyCacheRoot(), "web-engine", `wasm-bindgen-${bindgenDigest}`),
    url: `https://github.com/wasm-bindgen/wasm-bindgen/releases/download/${wasmBindgen.version}/wasm-bindgen-${wasmBindgen.version}-${host.bindgen}.tar.gz`,
    sha256: bindgenDigest,
    ready: (path) => hasFile(join(path, "wasm-bindgen")),
  });
  const binaryenDigest = checksum(binaryen.sha256, host.binaryen);
  const binaryenRoot = await pinnedArchive({
    name: `Binaryen ${binaryen.version}`,
    directory: join(ghosttyCacheRoot(), "web-engine", `binaryen-${binaryenDigest}`),
    url: `https://github.com/WebAssembly/binaryen/releases/download/${binaryen.version}/binaryen-${binaryen.version}-${host.binaryen}.tar.gz`,
    sha256: binaryenDigest,
    ready: (path) => hasFile(join(path, "bin", "wasm-opt")),
  });
  return {
    bindgen: join(bindgenRoot, "wasm-bindgen"),
    wasmOpt: join(binaryenRoot, "bin", "wasm-opt"),
  };
}

/** Compiles the binding crate and returns the unoptimized `wasm-bindgen --target web` output. */
function buildBindings(bindgen: string, directory: string): void {
  const sysroot = execFileSync("rustc", ["--print", "sysroot"], {
    cwd: repositoryRoot,
    encoding: "utf8",
  }).trim();
  if (!existsSync(join(sysroot, "lib", "rustlib", WASM_TARGET)))
    throw new Error(`Rust target ${WASM_TARGET} is missing: rustup target add ${WASM_TARGET}`);
  const { target_directory: target } = JSON.parse(
    execFileSync("cargo", ["metadata", "--no-deps", "--format-version", "1"], {
      cwd: repositoryRoot,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    }),
  ) as { target_directory: string };
  execFileSync(
    "cargo",
    ["build", "--release", "--locked", "--target", WASM_TARGET, "-p", CRATE, "--lib"],
    { cwd: repositoryRoot, stdio: "inherit" },
  );
  const compiled = join(target, WASM_TARGET, "release", `${BINDINGS}.wasm`);
  execFileSync(bindgen, ["--target", "web", "--out-dir", directory, compiled], {
    stdio: "inherit",
  });
}

/**
 * The generated declarations without the raw wasm exports: those are internal, and their names carry
 * compiler hashes that would make the committed file change for no reason.
 */
function publicDeclarations(source: string): string {
  const raw = /export interface InitOutput \{[^}]*\}/;
  if (!raw.test(source)) throw new Error("wasm-bindgen no longer declares InitOutput.");
  return source.replace(
    raw,
    "export interface InitOutput {\n  readonly memory: WebAssembly.Memory;\n}",
  );
}

function kilobytes(bytes: number): string {
  return `${(bytes / 1000).toFixed(0)} kB`.padStart(9);
}

function optimize(wasmOpt: string, input: string, name: string): string {
  const destination = join(output, name);
  // -O3 keeps the renderer fast.
  execFileSync(
    wasmOpt,
    ["-O3", ...FEATURES, "--strip-debug", "--strip-producers", input, "-o", destination],
    { stdio: "inherit" },
  );
  const before = readFileSync(input);
  const after = readFileSync(destination);
  return [
    name.padEnd(28),
    kilobytes(before.byteLength),
    kilobytes(gzipSync(before, { level: 9 }).byteLength),
    kilobytes(after.byteLength),
    kilobytes(gzipSync(after, { level: 9 }).byteLength),
  ].join(" ");
}

const { bindgen, wasmOpt } = await prepareTools();
const parser = await buildWasmLibVt();
const staging = mkdtempSync(join(tmpdir(), "sigo-web-engine-"));
try {
  buildBindings(bindgen, staging);
  mkdirSync(output, { recursive: true });
  const rows = [
    optimize(wasmOpt, parser, "ghostty-vt.wasm"),
    optimize(wasmOpt, join(staging, `${BINDINGS}_bg.wasm`), `${BINDINGS}_bg.wasm`),
  ];
  copyFileSync(join(staging, `${BINDINGS}.js`), join(output, `${BINDINGS}.js`));

  const declarations = join(output, `${BINDINGS}.d.ts`);
  const committed = existsSync(declarations) ? readFileSync(declarations, "utf8") : "";
  const generated = publicDeclarations(readFileSync(join(staging, `${BINDINGS}.d.ts`), "utf8"));
  writeFileSync(declarations, generated);

  console.log("Module                       compiled      gzip wasm-opt      gzip");
  for (const row of rows) console.log(row);
  if (committed !== generated) {
    console.error(
      "The binding interface changed: commit packages/terminal-engine/wasm/sigo_web_bindings.d.ts.",
    );
    if (process.env.CI) process.exitCode = 1;
  }
} finally {
  rmSync(staging, { recursive: true, force: true });
}
