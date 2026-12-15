import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "vitest";

import type { DaemonRegistration } from "../src/daemon-registration.ts";
import { ensureInteractiveDefinition, writeDefinition } from "../src/service-manager.ts";

const interactive = "<key>ProcessType</key><string>Interactive</string>\n";

async function withRegistration(
  manager: DaemonRegistration["manager"],
  run: (registration: DaemonRegistration) => Promise<void>,
) {
  const home = await mkdtemp(join(tmpdir(), "sigo-definition-"));
  try {
    await run({
      home,
      stateDirectory: join(home, "state"),
      label: "sh.sigo.daemon.test",
      definition: join(home, "services", "definition"),
      logFile: join(home, "logs", "daemon.log"),
      manager,
      environment: { HOME: home },
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

test("a new LaunchAgent runs the daemon at interactive priority", () =>
  withRegistration("launchd", async (registration) => {
    await writeDefinition(registration, "/tmp/sigo");
    expect(await readFile(registration.definition, "utf8")).toContain(interactive);
  }));

test("a LaunchAgent from an earlier release gains interactive priority and keeps its other keys", () =>
  withRegistration("launchd", async (registration) => {
    await writeDefinition(registration, "/tmp/a & b/sigo");
    const current = await readFile(registration.definition, "utf8");
    const earlier = current.replace(interactive, "");
    expect(earlier).not.toBe(current);
    await writeFile(registration.definition, earlier);

    await ensureInteractiveDefinition(registration);
    expect(await readFile(registration.definition, "utf8")).toBe(current);
    await ensureInteractiveDefinition(registration);
    expect(await readFile(registration.definition, "utf8")).toBe(current);
  }));

test("an explicit ProcessType and a systemd unit stay unchanged", async () => {
  await withRegistration("launchd", async (registration) => {
    await writeDefinition(registration, "/tmp/sigo");
    const custom = (await readFile(registration.definition, "utf8")).replace(
      "<string>Interactive</string>",
      "<string>Standard</string>",
    );
    await writeFile(registration.definition, custom);
    await ensureInteractiveDefinition(registration);
    expect(await readFile(registration.definition, "utf8")).toBe(custom);
  });
  await withRegistration("systemd", async (registration) => {
    await writeDefinition(registration, "/tmp/sigo");
    const unit = await readFile(registration.definition, "utf8");
    await ensureInteractiveDefinition(registration);
    expect(await readFile(registration.definition, "utf8")).toBe(unit);
  });
});
