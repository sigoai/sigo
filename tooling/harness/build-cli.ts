// `pnpm build:cli`: builds `target/release/sigo` and records the sources it was built from.
import { spawnSync } from "node:child_process";
import process from "node:process";

import { hashSigoSources, recordSigoSources, REPO_ROOT } from "./artifacts.ts";

// Hashed before the build, so that a file edited while Cargo runs counts as changed.
const sources = await hashSigoSources();
const { error, status } = spawnSync("cargo", ["build", "--release", "--locked", "-p", "sigo"], {
  cwd: REPO_ROOT,
  stdio: "inherit",
});
if (error) throw error;
if (status === 0) recordSigoSources(sources);
process.exitCode = status ?? 1;
