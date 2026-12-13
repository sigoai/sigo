import { equal } from "node:assert/strict";
import {
  lstatSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";

equal(process.platform, "linux");
for (const variable of ["DBUS_SESSION_BUS_ADDRESS", "DISPLAY", "WAYLAND_DISPLAY"]) {
  equal(process.env[variable], undefined, `Unset ${variable} before running this probe`);
}
const directory = mkdtempSync("/tmp/sigo-headless-");
const item = { service: "sigo-platform-spike", name: directory };
const value = "synthetic-credential";

async function observe(operation) {
  const start = performance.now();
  try {
    return { value: await operation(), ms: Math.round(performance.now() - start) };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : String(error),
      ms: Math.round(performance.now() - start),
    };
  }
}

try {
  const set = await observe(() => Bun.secrets.set({ ...item, value }));
  const get = await observe(() => Bun.secrets.get(item));
  const remove = await observe(() => Bun.secrets.delete(item));
  console.log(JSON.stringify({ bun: Bun.version, set, get, delete: remove }));
  equal(typeof set.error, "string", "Expected Secret Service to be unavailable in this probe");
  equal(lstatSync(directory).mode & 0o777, 0o700);

  const pending = directory + "/credential.pending";
  const path = directory + "/credential";
  writeFileSync(pending, value, { flag: "wx", mode: 0o600 });
  renameSync(pending, path);
  const file = lstatSync(path);
  equal(file.mode & 0o777, 0o600);
  equal(file.uid, process.getuid());
  equal(readFileSync(path, "utf8"), value);
  unlinkSync(path);
  equal(lstatSync(path, { throwIfNoEntry: false }), undefined);
  console.log(JSON.stringify({ fallback: "write, read, unlink", mode: "0600" }));
} finally {
  rmSync(directory, { recursive: true, force: true });
}
