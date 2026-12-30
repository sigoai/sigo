// Release binary guard (ADR-0072, ADR-0080): checks the linkage and size of a stripped `sigo`
// executable and prints its native sections. It warns from the watermark. `cargo bloat`, which
// builds `sigo` again, runs only over the budget, or at any size with --bloat, in the separate `bloat` profile so it never replaces the release binary.
//
// Usage: node tooling/check/rust-binary-guard.mjs [--target <triple>] [--binary <path>] [--bloat | --no-bloat]
import { spawnSync } from "node:child_process";
import { appendFileSync, closeSync, openSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const workspaceRoot = fileURLToPath(new URL("../..", import.meta.url));
const MIB = 1024 * 1024;
const MACOS_LIBRARIES = new Set(["/usr/lib/libSystem.B.dylib", "/usr/lib/libiconv.2.dylib"]);

const { values: options } = parseArgs({
  options: {
    target: { type: "string" },
    binary: { type: "string" },
    bloat: { type: "boolean", default: false },
    "no-bloat": { type: "boolean", default: false },
  },
});
if (options.bloat && options["no-bloat"]) {
  throw new Error("--bloat and --no-bloat cannot be used together.");
}
const binary =
  options.binary ?? join(workspaceRoot, "target", options.target ?? "", "release", "sigo");

const failures = [];

function inspect(command, flag) {
  const result = spawnSync(command, [flag, binary], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C" },
  });
  if (result.status === 0) return result.stdout;
  const reason = result.error?.message ?? result.stderr.trim();
  failures.push(`${command} ${flag} failed: ${reason}`);
  return undefined;
}

function readMagic() {
  const descriptor = openSync(binary, "r");
  try {
    const magic = Buffer.alloc(4);
    readSync(descriptor, magic, 0, 4, 0);
    return magic.toString("hex");
  } finally {
    closeSync(descriptor);
  }
}

function checkMacos() {
  const linkage = inspect("otool", "-L");
  if (linkage !== undefined) {
    const libraries = [...linkage.matchAll(/^\s+(.+) \(compatibility version /gm)].map(
      (match) => match[1],
    );
    if (libraries.length === 0) failures.push("otool -L listed no dynamic libraries");
    for (const library of libraries) {
      if (!MACOS_LIBRARIES.has(library)) failures.push(`disallowed dynamic library ${library}`);
    }
  }
  return inspect("size", "-m");
}

function checkLinux() {
  const segments = inspect("readelf", "-lW");
  if (segments !== undefined) {
    if (!/^\s+LOAD\s/m.test(segments)) failures.push("readelf -lW did not print program headers");
    if (/^\s+INTERP\s/m.test(segments)) {
      const interpreter = /\[Requesting program interpreter: (.+)\]/.exec(segments)?.[1];
      failures.push(`PT_INTERP requests ${interpreter ?? "an unknown interpreter"}`);
    }
  }
  const dynamic = inspect("readelf", "-dW");
  if (dynamic !== undefined) {
    // Static PIE executables keep a dynamic section for self-relocation, without DT_NEEDED.
    if (!/^(?:Dynamic section at offset |There is no dynamic section )/m.test(dynamic)) {
      failures.push("readelf -dW did not print the dynamic section");
    }
    for (const [, library] of dynamic.matchAll(/\(NEEDED\)\s+(?:Shared library: )?(.*)$/gm)) {
      failures.push(`DT_NEEDED ${library.replace(/^\[(.*)\]$/, "$1")}`);
    }
  }
  return inspect("readelf", "-SW");
}

const magic = readMagic();
const budgetMiB = magic === "7f454c46" ? 21 : 20;
const budgetBytes = budgetMiB * MIB;
const watermarkBytes = budgetBytes - 512 * 1024;
let sections;
if (magic === "cffaedfe") sections = checkMacos();
else if (magic === "7f454c46") sections = checkLinux();
else failures.push("unsupported executable format (expected 64-bit Mach-O or ELF)");

const { size } = statSync(binary);
if (size > budgetBytes) failures.push(`${size} bytes exceeds the ${budgetMiB} MiB size budget`);

const warnings = [];
if (size >= watermarkBytes && size <= budgetBytes) {
  const left = ((budgetBytes - size) / 1024).toFixed(0);
  warnings.push(`${left} KiB left of the ${budgetMiB} MiB size budget; see \`pnpm rust:bloat\``);
}
let bloat;
if (!options["no-bloat"] && (options.bloat || size > budgetBytes)) {
  const args = ["bloat", "--profile", "bloat", "--locked", "-p", "sigo", "--crates", "-n", "20"];
  if (options.target) args.push("--target", options.target);
  const result = spawnSync("cargo", args, {
    cwd: workspaceRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
  if (result.status === 0) bloat = result.stdout;
  else {
    const message =
      "cargo bloat failed (if it is not installed, run `cargo binstall cargo-bloat --locked`)";
    const required = options.bloat || process.env.CI !== undefined;
    (required ? failures : warnings).push(message);
  }
}

const lines = [
  `Binary: ${binary}`,
  `Size: ${(size / MIB).toFixed(2)} MiB (${size} bytes); budget ${budgetMiB} MiB`,
];
if (sections) lines.push("", sections.trim());
if (bloat) lines.push("", "cargo bloat --profile bloat (top 20 crates):", bloat.trim());
lines.push("", ...warnings.map((warning) => `WARN: ${warning}`));
lines.push(...failures.map((failure) => `FAIL: ${failure}`));
lines.push(failures.length > 0 ? "Release binary guard failed." : "Release binary guard passed.");

const report = `${lines.join("\n")}\n`;
process.stdout.write(report);
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n\`\`\`text\n${report}\`\`\`\n`);
}
if (failures.length > 0) process.exitCode = 1;
