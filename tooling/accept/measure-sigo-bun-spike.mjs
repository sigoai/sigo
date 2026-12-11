import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const path = process.argv[2];
if (!path) throw new Error("Usage: node tooling/accept/measure-sigo-bun-spike.mjs EXECUTABLE");
const executable = resolve(path);
const root = mkdtempSync(join(tmpdir(), "sigo-bench-"));
try {
  const env = {
    PATH: process.env.PATH,
    HOME: root,
    XDG_CONFIG_HOME: root,
    XDG_CACHE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_RUNTIME_DIR: root,
    XDG_STATE_HOME: root,
    SIGO_STATE_DIR: join(root, "state"),
  };
  console.log(`${process.platform}/${process.arch}, ${statSync(executable).size} bytes`);
  for (const command of ["help", "status"]) {
    const samples = [];
    for (let sample = 0; sample < 30; sample++) {
      const start = performance.now();
      const result = spawnSync(executable, [command], { cwd: root, env, timeout: 5000 });
      const elapsed = performance.now() - start;
      if (result.status !== 0)
        throw new Error(`${command}: ${result.error?.message ?? result.stderr?.toString("utf8")}`);
      samples.push(elapsed);
    }
    samples.sort((left, right) => left - right);
    console.log(
      `${command}, n=${samples.length}, p50=${samples[14].toFixed(1)} ms, p95=${samples[28].toFixed(1)} ms`,
    );
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
