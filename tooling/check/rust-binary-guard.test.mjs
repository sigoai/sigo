// Release binary guard: runs the CLI against fixture tool output and sparse binaries.
// The readelf fixtures were captured with GNU readelf 2.45.1 from a stripped Rust hello-world built
// for x86_64-unknown-linux-musl, once statically linked and once with `-crt-static`.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, test, vi } from "vitest";

const guard = fileURLToPath(new URL("rust-binary-guard.mjs", import.meta.url));
const fixtures = fileURLToPath(new URL("fixtures/rust-binary-guard/", import.meta.url));
const MACH_O = Buffer.from("cffaedfe", "hex");
const ELF = Buffer.from("7f454c46", "hex");
const BUDGET = 16_777_216;
const WATERMARK = 15_204_352;
const SYSTEM_LIBRARIES = ["/usr/lib/libSystem.B.dylib", "/usr/lib/libiconv.2.dylib"];

// Every case launches real processes, which can take seconds on a loaded machine.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const directories = [];
function temporaryDirectory() {
  const directory = mkdtempSync(join(tmpdir(), "sigo-binary-guard-"));
  directories.push(directory);
  return directory;
}

// Fake tools are written once because macOS scans every new executable on its first launch.
// They print `<tool><flag>.txt` from the sandbox and fail without one; `cargo.sh` scripts cargo.
let tools;
beforeAll(() => {
  tools = temporaryDirectory();
  const script = (name, body) => {
    writeFileSync(join(tools, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(tools, name), 0o755);
  };
  for (const tool of ["otool", "size", "readelf"]) {
    script(tool, `exec /bin/cat "$GUARD_SANDBOX/${tool}$1.txt"`);
  }
  script("cargo", 'echo "$*" >> "$GUARD_SANDBOX/cargo.log"\n. "$GUARD_SANDBOX/cargo.sh"');
});
afterAll(() => {
  for (const directory of directories) rmSync(directory, { recursive: true });
});

function sandbox({ magic, size = 4096, outputs, cargo = "exit 101" }) {
  const root = temporaryDirectory();
  if (typeof outputs === "string") cpSync(join(fixtures, outputs), root, { recursive: true });
  else {
    for (const [name, text] of Object.entries(outputs)) writeFileSync(join(root, name), text);
  }
  writeFileSync(join(root, "cargo.sh"), cargo);
  const binary = join(root, "sigo");
  writeFileSync(binary, magic);
  truncateSync(binary, size);
  return {
    root,
    cargoCalls() {
      const log = join(root, "cargo.log");
      return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
    },
    run(args = [], env = {}) {
      const result = spawnSync(process.execPath, [guard, "--binary", binary, ...args], {
        encoding: "utf8",
        env: { PATH: tools, GUARD_SANDBOX: root, ...env },
      });
      return { status: result.status, output: result.stdout + result.stderr };
    },
  };
}

function macos(libraries, options = {}) {
  const linked = libraries.map(
    (library) => `\t${library} (compatibility version 1.0.0, current version 1.0.0)\n`,
  );
  return sandbox({
    magic: MACH_O,
    outputs: {
      "otool-L.txt": `sigo:\n${linked.join("")}`,
      "size-m.txt": "Segment __TEXT: 16384\n\tSection __text: 8\n",
    },
    ...options,
  });
}

test("a macOS binary linking only the allowed system libraries passes", () => {
  const { status, output } = macos(SYSTEM_LIBRARIES).run();
  assert.equal(status, 0, output);
  assert.match(output, /Section __text: 8/);
});

test("a macOS binary linking any other library fails and names it", () => {
  for (const library of [
    "/System/Library/Frameworks/Security.framework/Versions/A/Security",
    "/System/Library/Frameworks/CoreServices.framework/Versions/A/CoreServices",
    "/usr/lib/libz.1.dylib",
    "@rpath/libSystem.B.dylib",
  ]) {
    const { status, output } = macos([...SYSTEM_LIBRARIES, library]).run();
    assert.equal(status, 1, output);
    assert.ok(output.includes(`FAIL: disallowed dynamic library ${library}`), output);
  }
});

test("unreadable macOS linkage output fails closed", () => {
  const { status, output } = macos([]).run();
  assert.equal(status, 1, output);
  assert.match(output, /FAIL: otool -L listed no dynamic libraries/);
});

test("a static Linux binary passes and prints its sections", () => {
  const { status, output } = sandbox({ magic: ELF, outputs: "linux-static" }).run();
  assert.equal(status, 0, output);
  assert.match(output, /\.rodata\s+PROGBITS/);
});

test("a dynamically linked Linux binary fails with its interpreter and libraries", () => {
  const { status, output } = sandbox({ magic: ELF, outputs: "linux-dynamic" }).run();
  assert.equal(status, 1, output);
  assert.match(output, /FAIL: PT_INTERP requests \/lib\/ld-musl-x86_64\.so\.1/);
  assert.match(output, /FAIL: DT_NEEDED libgcc_s\.so\.1/);
  assert.match(output, /FAIL: DT_NEEDED libc\.musl-x86_64\.so\.1/);
});

test("DT_NEEDED alone fails a Linux binary", () => {
  const box = sandbox({ magic: ELF, outputs: "linux-static" });
  cpSync(join(fixtures, "linux-dynamic/readelf-dW.txt"), join(box.root, "readelf-dW.txt"));
  const { status, output } = box.run();
  assert.equal(status, 1, output);
  assert.match(output, /FAIL: DT_NEEDED libgcc_s\.so\.1/);
  assert.doesNotMatch(output, /PT_INTERP/);
});

test("unrecognized or missing readelf output fails closed", () => {
  const box = sandbox({ magic: ELF, outputs: "linux-static" });
  writeFileSync(join(box.root, "readelf-dW.txt"), "");
  const silent = box.run();
  assert.equal(silent.status, 1, silent.output);
  assert.match(silent.output, /FAIL: readelf -dW did not print the dynamic section/);

  const missing = box.run([], { PATH: box.root });
  assert.equal(missing.status, 1, missing.output);
  assert.match(missing.output, /FAIL: readelf -lW failed/);
});

test("a file that is neither Mach-O nor ELF fails", () => {
  const { status, output } = sandbox({ magic: Buffer.from("#!/b"), outputs: {} }).run();
  assert.equal(status, 1, output);
  assert.match(output, /FAIL: unsupported executable format/);
});

const BLOAT_REPORT = 'echo " 12.3%  4.5MiB sigo_daemon"';
const BLOAT_COMMAND = "bloat --profile bloat --locked -p sigo --crates -n 20";

test("the size budget admits exactly 16 MiB and rejects one more byte", () => {
  const atBudget = macos(SYSTEM_LIBRARIES, { size: BUDGET, cargo: BLOAT_REPORT }).run();
  assert.equal(atBudget.status, 0, atBudget.output);
  assert.match(atBudget.output, /Size: 16\.00 MiB \(16777216 bytes\)/);

  const overBudget = macos(SYSTEM_LIBRARIES, { size: BUDGET + 1, cargo: BLOAT_REPORT });
  const { status, output } = overBudget.run();
  assert.equal(status, 1, output);
  assert.match(output, /FAIL: 16777217 bytes exceeds the 16 MiB size budget/);
  assert.match(output, /sigo_daemon/);
  assert.deepEqual(overBudget.cargoCalls(), [BLOAT_COMMAND]);
});

test("cargo bloat runs from the 14.5 MiB watermark and not below it", () => {
  const below = macos(SYSTEM_LIBRARIES, { size: WATERMARK - 1, cargo: BLOAT_REPORT });
  assert.equal(below.run().status, 0);
  assert.deepEqual(below.cargoCalls(), []);

  const reached = macos(SYSTEM_LIBRARIES, { size: WATERMARK, cargo: BLOAT_REPORT });
  const { status, output } = reached.run(["--target", "x86_64-apple-darwin"]);
  assert.equal(status, 0, output);
  assert.match(output, /sigo_daemon/);
  assert.deepEqual(reached.cargoCalls(), [`${BLOAT_COMMAND} --target x86_64-apple-darwin`]);
});

test("--bloat runs the analysis for a small binary", () => {
  const box = macos(SYSTEM_LIBRARIES, { cargo: BLOAT_REPORT });
  const { status, output } = box.run(["--bloat"]);
  assert.equal(status, 0, output);
  assert.match(output, /sigo_daemon/);
});

test("--no-bloat skips cargo bloat at the watermark while still enforcing the size budget", () => {
  const atWatermark = macos(SYSTEM_LIBRARIES, { size: WATERMARK });
  const passed = atWatermark.run(["--no-bloat"], { CI: "true" });
  assert.equal(passed.status, 0, passed.output);
  assert.deepEqual(atWatermark.cargoCalls(), []);

  const overBudget = macos(SYSTEM_LIBRARIES, { size: BUDGET + 1 });
  const failed = overBudget.run(["--no-bloat"], { CI: "true" });
  assert.equal(failed.status, 1, failed.output);
  assert.match(failed.output, /FAIL: 16777217 bytes exceeds the 16 MiB size budget/);
  assert.deepEqual(overBudget.cargoCalls(), []);

  const conflicting = macos(SYSTEM_LIBRARIES).run(["--bloat", "--no-bloat"]);
  assert.notEqual(conflicting.status, 0, conflicting.output);
  assert.match(conflicting.output, /--bloat and --no-bloat cannot be used together/);
});

test("a failed bloat analysis fails CI and only warns locally", () => {
  const local = macos(SYSTEM_LIBRARIES, { size: WATERMARK }).run();
  assert.equal(local.status, 0, local.output);
  assert.match(local.output, /WARN: cargo bloat failed.*cargo binstall cargo-bloat/);

  const ci = macos(SYSTEM_LIBRARIES, { size: WATERMARK }).run([], { CI: "true" });
  assert.equal(ci.status, 1, ci.output);
  assert.match(ci.output, /FAIL: cargo bloat failed/);
});

test("the report is appended to the GitHub step summary", () => {
  const box = macos([...SYSTEM_LIBRARIES, "/usr/lib/libz.1.dylib"]);
  const summary = join(box.root, "summary.md");
  box.run([], { GITHUB_STEP_SUMMARY: summary });
  assert.match(readFileSync(summary, "utf8"), /FAIL: disallowed dynamic library/);
});
