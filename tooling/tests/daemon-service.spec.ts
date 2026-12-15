import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { refreshInactiveDaemonDefinition } from "../../apps/cli/src/daemon-service.ts";
import { hasVersionedDefinition, writeDefinition } from "../../apps/cli/src/service-manager.ts";
import { compiledSigo, runHostDaemon, runSigo, runSigoCapture } from "./host-daemon-fixture.ts";

const serviceOutput = z.object({
  installed: z.boolean().optional(),
  label: z.string(),
  pid: z.number().nullable().optional(),
  state: z.string().optional(),
  text: z.string().optional(),
});

const shim = fileURLToPath(new URL("../../apps/cli/shim/sigo", import.meta.url));

test("the installed shim follows current and preserves arguments and exit status", () => {
  const home = mkdtempSync(join(tmpdir(), "sigo-shim-"));
  try {
    const root = join(home, ".sigo", "runtime");
    for (const [version, code] of [
      ["1.0.0", 0],
      ["2.0.0", 7],
    ] as const) {
      const release = join(root, "versions", version);
      mkdirSync(release, { recursive: true });
      const executable = join(release, "sigo");
      writeFileSync(executable, `#!/bin/sh\nprintf '%s\\n' '${version}' "$@"\nexit ${code}\n`);
      chmodSync(executable, 0o755);
    }
    const current = join(root, "current");
    const invoke = (...args: string[]) =>
      spawnSync(shim, args, { env: { PATH: process.env.PATH, HOME: home }, encoding: "utf8" });

    expect(invoke().status).toBe(1);
    symlinkSync("versions/1.0.0", current);
    expect(invoke("arg with spaces", "--json")).toMatchObject({
      status: 0,
      stdout: "1.0.0\narg with spaces\n--json\n",
    });
    rmSync(current);
    symlinkSync("versions/2.0.0", current);
    expect(invoke()).toMatchObject({ status: 7, stdout: "2.0.0\n" });
    rmSync(current);
    symlinkSync("../outside", current);
    mkdirSync(join(home, ".sigo", "outside"));
    expect(invoke()).toMatchObject({
      status: 1,
      stderr: expect.stringContaining("sigo update"),
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("daemon install reports how to recover an empty runtime store", () => {
  const home = mkdtempSync(join(tmpdir(), "sigo-empty-runtime-"));
  try {
    const result = runSigoCapture({ HOME: home, PATH: process.env.PATH }, [
      "daemon",
      "install",
      "--json",
    ]);
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      type: "error",
      error: { code: "failed", next: "sigo update" },
    });
    expect(existsSync(join(home, "Library", "LaunchAgents"))).toBe(false);
    expect(existsSync(join(home, ".config", "systemd", "user"))).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("the compiled managed daemon serves an existing closed WAL database without sidecar files", async () => {
  const home = mkdtempSync(join("/tmp", "sigo-wal-"));
  const databasePath = join(home, "bots.sqlite");
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  try {
    {
      using db = new DatabaseSync(databasePath);
      expect(db.prepare("PRAGMA journal_mode = WAL").get()?.journal_mode).toBe("wal");
      db.exec("PRAGMA user_version = 1");
    }
    expect(existsSync(`${databasePath}-wal`)).toBe(false);
    expect(existsSync(`${databasePath}-shm`)).toBe(false);

    daemon = runHostDaemon(
      {
        HOME: home,
        PATH: process.env.PATH,
        HC_SOCKET: join(home, "missing.sock"),
        SIGO_STATE_DIR: home,
        SIGO_SERVICE_ORIGIN: "http://127.0.0.1:1",
        SIGO_DAEMON_MANAGED: "1",
      },
      15_000,
    );
    await daemon.origin;
  } finally {
    await daemon?.stop();
    rmSync(home, { recursive: true, force: true });
  }
});

test("native user manager runs, stops, and unregisters independent Host daemon services", async () => {
  test.skip(
    process.env.SIGO_TEST_USER_SERVICES !== "1",
    "Requires a disposable launchd or systemd user session (SIGO_TEST_USER_SERVICES=1).",
  );
  test.setTimeout(90_000);

  const root = realpathSync(mkdtempSync(join("/tmp", "sigo-svc-")));
  const first = join(root, "a & %$");
  const second = join(root, "b");
  const alias = join(root, "alias");
  const home = process.platform === "darwin" ? join(root, "home") : homedir();
  const store = join(home, ".sigo", "runtime");
  const release = join(store, "versions", "0.0.0-ci");
  const executable = join(release, "sigo");
  const serviceOrigin = "http://127.0.0.1:1";
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    SIGO_SERVICE_ORIGIN: serviceOrigin,
    DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
    XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
  };
  const service = (state: string, action: string, overrideOrigin = serviceOrigin) => {
    const result = runSigoCapture(
      { ...env, SIGO_STATE_DIR: state, SIGO_SERVICE_ORIGIN: overrideOrigin },
      ["daemon", action, "--json"],
    );
    expect(result.code, result.output).toBe(0);
    const output: unknown = JSON.parse(result.stdout);
    return serviceOutput.parse(output);
  };
  const registeredService = (directory: string, label: string) => {
    const mac = process.platform === "darwin";
    return {
      home,
      stateDirectory: directory,
      label,
      definition: mac
        ? join(home, "Library", "LaunchAgents", `${label}.plist`)
        : join(home, ".config", "systemd", "user", `${label}.service`),
      logFile: join(directory, "logs", `${label}.log`),
      manager: mac ? ("launchd" as const) : ("systemd" as const),
      environment: {
        HOME: home,
        SIGO_STATE_DIR: directory,
        SIGO_SERVICE_ORIGIN: serviceOrigin,
        SIGO_DAEMON_MANAGED: "1",
      },
    };
  };
  const launcher = join(store, "daemon", "sigo");
  const prepareLaunchAgent = async (directory: string, label: string) => {
    mkdirSync(dirname(launcher), { recursive: true, mode: 0o700 });
    copyFileSync(shim, launcher);
    chmodSync(launcher, 0o755);
    await writeDefinition(registeredService(directory, label), launcher);
  };
  const processFor = async (directory: string) => {
    await expect
      .poll(() => runSigo({ ...env, SIGO_STATE_DIR: directory }, "status").output, {
        timeout: 20_000,
      })
      .toContain("Computer service is running");
    const { pid, state } = service(directory, "status");
    expect(state).toBe("running");
    expect(pid).toBeGreaterThan(0);
    return pid;
  };
  const gone = async (pid: number | null | undefined) => {
    if (typeof pid !== "number") throw new Error("Expected a service PID.");
    await expect
      .poll(() => {
        try {
          process.kill(pid, 0);
          return false;
        } catch (error) {
          return error instanceof Error && "code" in error && error.code === "ESRCH";
        }
      })
      .toBe(true);
  };

  let ownsFixture = false;
  try {
    // An existing runtime store belongs to the caller, even in an explicitly disposable session.
    mkdirSync(dirname(store), { recursive: true, mode: 0o700 });
    mkdirSync(store, { mode: 0o700 });
    ownsFixture = true;
    mkdirSync(release, { recursive: true, mode: 0o700 });
    copyFileSync(compiledSigo(), executable);
    chmodSync(executable, 0o755);
    if (process.platform === "darwin")
      execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", executable]);
    symlinkSync("versions/0.0.0-ci", join(store, "current"));

    const initial = service(first, "status");
    expect(initial).toMatchObject({ installed: false, state: "not_installed" });
    if (process.platform === "darwin") {
      const rejected = runSigoCapture({ ...env, SIGO_STATE_DIR: first }, [
        "daemon",
        "install",
        "--json",
      ]);
      expect(rejected.code, rejected.output).toBe(1);
      expect(JSON.parse(rejected.stdout)).toMatchObject({
        type: "error",
        error: { code: "failed", next: "sigo update" },
      });
      expect(service(first, "status").installed).toBe(false);
      // The native lifecycle fixture uses an ad hoc executable. Release CI checks the signed install path.
      await prepareLaunchAgent(first, initial.label);
    }
    const a = service(first, "install");
    const originalPid = await processFor(first);
    const doctor = runSigoCapture({ ...env, SIGO_STATE_DIR: first }, [
      "doctor",
      "--offline",
      "--json",
    ]);
    expect(JSON.parse(doctor.stdout)).toMatchObject({
      type: "doctor",
      checks: expect.arrayContaining([
        expect.objectContaining({
          id: "daemon_registration",
          status: "pass",
          code: "registered_running",
        }),
        ...(process.platform === "linux"
          ? [expect.objectContaining({ id: "linger", status: "pass", code: "enabled" })]
          : []),
      ]),
    });
    if (process.platform === "darwin") {
      const definition = join(env.HOME, "Library", "LaunchAgents", `${a.label}.plist`);
      expect(
        execFileSync("/usr/bin/plutil", ["-extract", "RunAtLoad", "raw", definition], {
          encoding: "utf8",
        }).trim(),
      ).toBe("true");
      expect(
        execFileSync("/usr/bin/plutil", ["-extract", "ProcessType", "raw", definition], {
          encoding: "utf8",
        }).trim(),
      ).toBe("Interactive");
      expect(
        execFileSync(
          "/usr/bin/plutil",
          ["-extract", "AssociatedBundleIdentifiers.0", "raw", definition],
          { encoding: "utf8" },
        ).trim(),
      ).toBe("sh.sigo.desktop");
    } else {
      expect(
        execFileSync("/usr/bin/systemctl", ["--user", "is-enabled", `${a.label}.service`], {
          env,
          encoding: "utf8",
        }).trim(),
      ).toBe("enabled");
    }
    symlinkSync(first, alias);
    expect(service(alias, "install")).toMatchObject({
      installed: true,
      label: a.label,
      pid: originalPid,
    });
    expect(service(alias, "status", "https://api.staging.sigo.sh")).toMatchObject({
      installed: false,
      state: "not_installed",
      label: expect.not.stringMatching(a.label),
    });
    if (process.platform === "darwin") {
      await prepareLaunchAgent(second, service(second, "status").label);
    }
    const b = service(second, "install");
    const otherPid = await processFor(second);
    expect(a.label).not.toBe(b.label);
    expect(originalPid).not.toBe(otherPid);

    await expect
      .poll(() => service(first, "logs").text)
      .toMatch(/Listening at http:\/\/127\.0\.0\.1:\d+/);
    expect(service(first, "logs").text).not.toContain("open within");

    expect(service(alias, "stop")).toMatchObject({ installed: true, state: "stopped" });
    await gone(originalPid);
    expect(service(second, "status")).toMatchObject({ state: "running", pid: otherPid });
    const firstRegistration = registeredService(first, a.label);
    expect(readFileSync(firstRegistration.definition, "utf8")).toContain(launcher);
    // Exercise migration from a definition installed by the previous CLI.
    await writeDefinition(firstRegistration, executable);
    expect(await hasVersionedDefinition(firstRegistration)).toBe(true);
    const upgraded = join(store, "versions", "0.0.0-upgraded", "sigo");
    mkdirSync(dirname(upgraded), { recursive: true, mode: 0o700 });
    copyFileSync(executable, upgraded);
    chmodSync(upgraded, 0o755);
    symlinkSync("versions/0.0.0-upgraded", join(store, "next"));
    renameSync(join(store, "next"), join(store, "current"));

    // The signed updater runs this reconciliation after selecting current for a stopped service.
    const previousHome = process.env.HOME;
    const previousOrigin = process.env.SIGO_SERVICE_ORIGIN;
    try {
      process.env.HOME = home;
      process.env.SIGO_SERVICE_ORIGIN = serviceOrigin;
      await refreshInactiveDaemonDefinition(first, readFileSync(shim, "utf8"));
    } finally {
      if (previousHome === undefined) delete process.env.HOME;
      else process.env.HOME = previousHome;
      if (previousOrigin === undefined) delete process.env.SIGO_SERVICE_ORIGIN;
      else process.env.SIGO_SERVICE_ORIGIN = previousOrigin;
    }
    expect(await hasVersionedDefinition(firstRegistration)).toBe(false);
    expect(service(first, "status")).toMatchObject({ state: "stopped", pid: null });
    expect(service(second, "status")).toMatchObject({ state: "running", pid: otherPid });
    service(first, "start");
    const restartedPid = await processFor(first);
    expect(
      execFileSync("ps", ["-p", String(restartedPid), "-o", "command="], { encoding: "utf8" }),
    ).toContain(upgraded);
    expect(service(second, "status")).toMatchObject({ state: "running", pid: otherPid });

    service(first, "restart");
    await gone(restartedPid);
    const finalPid = await processFor(first);

    expect(service(alias, "uninstall")).toMatchObject({ installed: false, state: "not_installed" });
    await gone(finalPid);
    expect(service(second, "status")).toMatchObject({ state: "running", pid: otherPid });
    expect(service(second, "uninstall")).toMatchObject({
      installed: false,
      state: "not_installed",
    });
    await gone(otherPid);
  } catch (error: unknown) {
    for (const [name, directory] of [
      ["first", first],
      ["second", second],
    ] as const) {
      const status = runSigoCapture({ ...env, SIGO_STATE_DIR: directory }, [
        "daemon",
        "status",
        "--json",
      ]);
      const logs = runSigoCapture({ ...env, SIGO_STATE_DIR: directory }, ["daemon", "logs"]);
      await test.info().attach(`${name}-native-service`, {
        body: `${status.output}\n${logs.output}`,
        contentType: "text/plain",
      });
    }
    throw error;
  } finally {
    if (ownsFixture) {
      try {
        for (const directory of [first, second]) service(directory, "uninstall");
      } finally {
        rmSync(store, { recursive: true, force: true });
      }
    }
    rmSync(root, { recursive: true, force: true });
  }
});
