// Rust tool inventory shared by `pnpm rust:check` and the `pnpm harness status` rust probe (ADR-0080).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const channel = /^channel = "([^"]+)"$/m.exec(
  readFileSync(fileURLToPath(new URL("../../rust-toolchain.toml", import.meta.url)), "utf8"),
)?.[1];
if (!channel) throw new Error("rust-toolchain.toml must pin a toolchain channel.");
/** The pinned version in rust-toolchain.toml. */
export const RUST_VERSION = channel;

/** Remedy for each tool, keyed by the name reported to users. */
const REMEDIES = {
  cargo: `rustup toolchain install ${RUST_VERSION}`,
  rustfmt: `rustup component add rustfmt --toolchain ${RUST_VERSION}`,
  clippy: `rustup component add clippy --toolchain ${RUST_VERSION}`,
  "cargo-nextest": "cargo binstall cargo-nextest",
  "cargo-deny": "cargo binstall cargo-deny",
  "cargo-machete": "cargo binstall cargo-machete",
  "cargo-bloat": "cargo binstall cargo-bloat",
};

const VERSION_ARGS = {
  cargo: ["--version"],
  rustfmt: ["fmt", "--version"],
  clippy: ["clippy", "--version"],
  "cargo-nextest": ["nextest", "--version"],
  "cargo-deny": ["deny", "--version"],
  "cargo-machete": ["machete", "--version"],
  "cargo-bloat": ["bloat", "--version"],
};

/**
 * Checks the named tools with `run(command, args)`, which resolves to `{ stdout }` and rejects when the command fails.
 * Returns one `{ name, available, remedy }` per name, in order.
 */
export function inspectRustTools(names, { run }) {
  return Promise.all(
    names.map(async (name) => {
      let available;
      try {
        await run("cargo", VERSION_ARGS[name]);
        available = true;
      } catch {
        available = false;
      }
      return { name, available, remedy: REMEDIES[name] };
    }),
  );
}
