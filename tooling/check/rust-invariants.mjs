// Static source rules for the native Rust crates, run first by `pnpm rust:check` (ADR-0080).
// Usage: node tooling/check/rust-invariants.mjs [workspace root]
// It reads source text only, so it must stay under 50 ms. Add a rule by appending to RULES.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const FORBID_UNSAFE = "#![forbid(unsafe_code)]";
/** Crate roots that may contain `unsafe`, with the attributes each must carry instead (ADR-0079). */
const UNSAFE_ROOTS = {
  "crates/sigo-platform/src/lib.rs": [
    "#![deny(clippy::undocumented_unsafe_blocks)]",
    "#![deny(unsafe_op_in_unsafe_fn)]",
  ],
  // Only the Linux musl mimalloc setup.
  "crates/sigo/src/main.rs": [
    '#![cfg_attr(not(all(target_os = "linux", target_env = "musl")), forbid(unsafe_code))]',
  ],
};

const COMMENT_OR_LITERAL =
  /\/\/[^\n]*|\/\*[\s\S]*?\*\/|r(#*)"[\s\S]*?"\1|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[^\n]|[^'\\\n])'/g;

/** Blanks comments, and literals too unless `keepLiterals`; line numbers stay the same. */
function code(source, { keepLiterals = false } = {}) {
  return source.replace(COMMENT_OR_LITERAL, (match) => {
    if (keepLiterals && !/^\/[/*]/.test(match)) return match;
    return match.replace(/[^\n]/g, " ");
  });
}

const squash = (text) => text.replace(/\s+/g, "");

function rustFiles(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { recursive: true })
    .filter((file) => file.endsWith(".rs"))
    .map((file) => join(directory, file));
}

/** Library and binary roots of a crate, including `src/bin`. */
function productionRoots(crate) {
  const bin = join(crate, "src", "bin");
  const binaries = existsSync(bin)
    ? readdirSync(bin).map((name) => (name.endsWith(".rs") ? name : join(name, "main.rs")))
    : [];
  return [
    join(crate, "src", "lib.rs"),
    join(crate, "src", "main.rs"),
    ...binaries.map((name) => join(bin, name)),
  ].filter((file) => existsSync(file));
}

/** Every production crate root keeps `unsafe` out, apart from UNSAFE_ROOTS. */
function checkCrateRoots({ crates, path, read }) {
  return crates.flatMap(productionRoots).flatMap((file) => {
    const source = squash(code(read(file), { keepLiterals: true }));
    const required = UNSAFE_ROOTS[path(file)] ?? [FORBID_UNSAFE];
    return required
      .filter((attribute) => !source.includes(squash(attribute)))
      .map((attribute) => `${path(file)}:1: crate root must declare ${attribute}`);
  });
}

/** Tests, examples, benches, and build scripts are separate crates that no library root covers. */
function checkAuxiliaryTargets({ crates, path, read }) {
  return crates
    .flatMap((crate) => {
      if (path(crate) === "crates/sigo-platform") return [];
      const directories = ["tests", "examples", "benches"].map((name) => join(crate, name));
      const buildScript = join(crate, "build.rs");
      return directories.flatMap(rustFiles).concat(existsSync(buildScript) ? [buildScript] : []);
    })
    .flatMap((file) => {
      const source = read(file);
      // Most files never mention it, so they skip the slower literal pass.
      const index = source.includes("unsafe") ? code(source).search(/\bunsafe\b/) : -1;
      if (index === -1) return [];
      const line = source.slice(0, index).split("\n").length;
      return [`${path(file)}:${line}: use a safe sigo-platform function instead of unsafe`];
    });
}

const RULES = [checkCrateRoots, checkAuxiliaryTargets];

const root = resolve(process.argv[2] ?? fileURLToPath(new URL("../..", import.meta.url)));
const cratesDirectory = join(root, "crates");
const crates = readdirSync(cratesDirectory)
  .map((name) => join(cratesDirectory, name))
  .filter((crate) => existsSync(join(crate, "Cargo.toml")));
if (crates.length === 0) throw new Error(`No crates found in ${cratesDirectory}`);

const workspace = {
  crates,
  path: (file) => relative(root, file).split(sep).join("/"),
  read: (file) => readFileSync(file, "utf8"),
};
const violations = RULES.flatMap((rule) => rule(workspace));
if (violations.length > 0) {
  console.error(`Rust source rules failed (ADR-0079):\n${violations.join("\n")}`);
  process.exitCode = 1;
}
