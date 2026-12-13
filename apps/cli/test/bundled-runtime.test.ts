import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, test } from "vitest";

import { installBundledRuntime, RuntimeConfirmationUnavailable } from "../src/runtime-update.ts";

let home: string;
let bundled: string;
let runtime: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "sigo-bundled-runtime-"));
  runtime = join(home, ".sigo", "runtime");
  bundled = join(home, "installer-sigo");
  await writeFile(bundled, "#!/bin/sh\necho bundled\n");
  await chmod(bundled, 0o755);
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

const install = (version: string, confirm?: (version: string) => Promise<void>) =>
  installBundledRuntime({
    home,
    executable: bundled,
    version,
    verifyPlatform: async () => undefined,
    ...(confirm && { confirm }),
  });

async function selectInstalled(version: string) {
  const directory = join(runtime, "versions", version);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const executable = join(directory, "sigo");
  await writeFile(executable, `#!/bin/sh\necho ${version}\n`);
  await chmod(executable, 0o500);
  await rm(join(runtime, "current"), { force: true });
  await symlink(join("versions", version), join(runtime, "current"));
}

test("seeds an empty store from the installer executable", async () => {
  await expect(install("0.1.9")).resolves.toEqual({
    version: "0.1.9",
    changed: true,
    active: false,
  });
  expect(await readlink(join(runtime, "current"))).toBe(join("versions", "0.1.9"));
  expect(await readFile(join(runtime, "current", "sigo"), "utf8")).toContain("bundled");
});

test("upgrades an older selected runtime that no daemon is serving", async () => {
  await install("0.1.0");
  await selectInstalled("0.1.7");
  await expect(install("0.1.9")).resolves.toEqual({
    version: "0.1.9",
    changed: true,
    active: false,
  });
  expect(await readlink(join(runtime, "current"))).toBe(join("versions", "0.1.9"));
});

test("keeps a newer selected runtime", async () => {
  await install("0.1.0");
  await selectInstalled("0.2.0");
  await expect(install("0.1.9")).resolves.toEqual({
    version: "0.2.0",
    changed: false,
    active: false,
  });
  expect(await readlink(join(runtime, "current"))).toBe(join("versions", "0.2.0"));
});

test("repairs a selection whose version directory is missing", async () => {
  await install("0.1.0");
  await rm(join(runtime, "current"));
  await symlink(join("versions", "0.1.7"), join(runtime, "current"));
  await expect(install("0.1.9")).resolves.toMatchObject({ version: "0.1.9", changed: true });
  expect(await readlink(join(runtime, "current"))).toBe(join("versions", "0.1.9"));
});

test("hot upgrades a serving daemon only after it confirms the release", async () => {
  await install("0.1.0");
  await selectInstalled("0.1.7");
  const confirmed: string[] = [];
  await expect(
    install("0.1.9", async (version) => {
      expect(await readlink(join(runtime, "current"))).toBe(join("versions", "0.1.7"));
      confirmed.push(version);
    }),
  ).resolves.toEqual({ version: "0.1.9", changed: true, active: true });
  expect(confirmed).toEqual(["0.1.9"]);
  expect(await readlink(join(runtime, "current"))).toBe(join("versions", "0.1.9"));
});

test("selects the release when the daemon stops before confirming it", async () => {
  await install("0.1.0");
  await selectInstalled("0.1.7");
  await expect(
    install("0.1.9", () => Promise.reject(new RuntimeConfirmationUnavailable())),
  ).resolves.toEqual({ version: "0.1.9", changed: true, active: false });
  expect(await readlink(join(runtime, "current"))).toBe(join("versions", "0.1.9"));
});

test("keeps the previous release when a serving daemon rejects the candidate", async () => {
  await install("0.1.0");
  await selectInstalled("0.1.7");
  await expect(
    install("0.1.9", () => Promise.reject(new Error("Candidate failed health checks."))),
  ).rejects.toThrow("Candidate failed health checks.");
  expect(await readlink(join(runtime, "current"))).toBe(join("versions", "0.1.7"));
});
