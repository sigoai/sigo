import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { signInOnWeb } from "../../apps/server/test/web-sign-in.ts";
import { createdPersonalAccessTokenSchema } from "../../contexts/accounts/src/contract.ts";
import { accountEnvironmentsSchema } from "../../contexts/relay/src/contract.ts";
import { startLocalService } from "./account-fixture.ts";
import { compiledSigo, runHostDaemon, runSigo, runSigoCapture } from "./host-daemon-fixture.ts";

const serviceOutput = z.object({
  installed: z.boolean().optional(),
  label: z.string(),
  pid: z.number().nullable().optional(),
  state: z.string().optional(),
  text: z.string().optional(),
});

function xmlEscape(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/** Writes the LaunchAgent `sigo daemon install` renders, so install keeps it without a release signature. */
function writeTestLaunchAgent(options: {
  home: string;
  stateDirectory: string;
  label: string;
  serviceOrigin: string;
}): string {
  const launcher = join(options.home, ".sigo-host", "runtime", "current", "sigo");
  const agentsDir = join(options.home, "Library", "LaunchAgents");
  const logFile = join(options.stateDirectory, "logs", `${options.label}.log`);
  mkdirSync(agentsDir, { recursive: true, mode: 0o700 });
  mkdirSync(dirname(logFile), { recursive: true, mode: 0o700 });
  const definition = join(agentsDir, `${options.label}.plist`);
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
<key>Label</key><string>${xmlEscape(options.label)}</string>
<key>AssociatedBundleIdentifiers</key><array><string>sh.sigo.desktop</string></array>
<key>ProgramArguments</key><array><string>${xmlEscape(launcher)}</string><string>daemon</string><string>run</string></array>
<key>ProcessType</key><string>Interactive</string>
<key>RunAtLoad</key><true/>
<key>ExitTimeOut</key><integer>10</integer>
<key>ThrottleInterval</key><integer>10</integer>
<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
<key>EnvironmentVariables</key><dict>
<key>HOME</key><string>${xmlEscape(options.home)}</string>
<key>SIGO_STATE_DIR</key><string>${xmlEscape(options.stateDirectory)}</string>
<key>SIGO_SERVICE_ORIGIN</key><string>${xmlEscape(options.serviceOrigin)}</string>
<key>SIGO_DAEMON_MANAGED</key><string>1</string>
</dict>
<key>StandardOutPath</key><string>${xmlEscape(logFile)}</string>
<key>StandardErrorPath</key><string>${xmlEscape(logFile)}</string>
</dict>
</plist>
`;
  writeFileSync(definition, plist, { mode: 0o600 });
  return definition;
}

function legacyServiceDir(home: string): { dir: string; ext: string } {
  return process.platform === "darwin"
    ? { dir: join(home, "Library", "LaunchAgents"), ext: ".plist" }
    : { dir: join(home, ".config", "systemd", "user"), ext: ".service" };
}

test("the installed shim follows current and preserves arguments and exit status", () => {
  const home = mkdtempSync(join(tmpdir(), "sigo-shim-"));
  const binDir = join(home, "bin");
  try {
    const bootstrap = runSigoCapture(
      {
        HOME: home,
        PATH: process.env.PATH,
        SIGO_STATE_DIR: join(home, "state"),
        SIGO_SERVICE_ORIGIN: "http://127.0.0.1:1",
      },
      ["update", "--bootstrap", "--install-command", "--bin-dir", binDir],
    );
    expect(bootstrap.code, bootstrap.output).toBe(0);
    const shim = join(binDir, "sigo");
    expect(existsSync(shim)).toBe(true);

    const root = join(home, ".sigo-host", "runtime");
    rmSync(root, { recursive: true, force: true });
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
    mkdirSync(join(home, ".sigo-host", "outside"), { recursive: true });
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

test("Rust cutover install idempotently unregisters legacy sh.sigo.daemon.* services, prints re-link guidance, and preserves Computer quota", async () => {
  test.setTimeout(60_000);
  const home = mkdtempSync(join(tmpdir(), "sigo-cutover-"));
  const stateDir = join(home, "state");
  const binDir = join(home, "bin");
  const github = fakeGitHub();
  const started = await startLocalService({ webOrigin: "https://web.test", github });
  try {
    const session = await signInOnWeb(started.service, github);
    const patResponse = await started.service.fetch("/api/auth/personal-access-token/create", {
      method: "POST",
      headers: { Authorization: `Bearer ${session}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "cutover-test", expiresInDays: 7 }),
    });
    expect(patResponse.status).toBe(200);
    const pat = createdPersonalAccessTokenSchema.parse(await patResponse.json());

    const env = {
      HOME: home,
      PATH: process.env.PATH,
      SIGO_STATE_DIR: stateDir,
      SIGO_SERVICE_ORIGIN: started.service.origin.origin,
    };

    // Link this Computer so the account has 1 active Computer quota slot before cutover.
    const linked = runSigoCapture(env, ["computer", "link", "--token", pat.token, "--json"]);
    expect(linked.code, linked.output).toBe(0);

    const listComputers = async () => {
      const response = await started.service.fetch("/v1/account/environments", {
        headers: { Authorization: `Bearer ${session}` },
      });
      expect(response.status).toBe(200);
      return accountEnvironmentsSchema.parse(await response.json()).environments;
    };
    const beforeCutover = await listComputers();
    expect(beforeCutover).toHaveLength(1);

    // Stage a legacy TypeScript sh.sigo.daemon.* service unit alongside a Rust sh.sigo.host.* sibling.
    const { dir, ext } = legacyServiceDir(home);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const legacyFile = join(dir, `sh.sigo.daemon.legacy1.unit1${ext}`);
    const rustSiblingFile = join(dir, `sh.sigo.host.keep1.unit1${ext}`);
    writeFileSync(legacyFile, "# legacy TS Host daemon service\n", { mode: 0o600 });
    writeFileSync(rustSiblingFile, "# Rust Host daemon service\n", { mode: 0o600 });
    let legacyWantsLink: string | undefined;
    if (process.platform === "linux") {
      const wantsDir = join(dir, "default.target.wants");
      mkdirSync(wantsDir, { recursive: true, mode: 0o700 });
      legacyWantsLink = join(wantsDir, `sh.sigo.daemon.legacy1.unit1${ext}`);
      symlinkSync(legacyFile, legacyWantsLink);
    }

    // First cutover bootstrap removes the legacy service and prints re-link / re-approve guidance.
    const first = runSigoCapture(env, [
      "update",
      "--bootstrap",
      "--install-command",
      "--bin-dir",
      binDir,
    ]);
    expect(first.code, first.output).toBe(0);
    expect(existsSync(legacyFile)).toBe(false);
    if (legacyWantsLink) expect(existsSync(legacyWantsLink)).toBe(false);
    expect(existsSync(rustSiblingFile)).toBe(true);
    expect(first.stdout).toContain("sh.sigo.daemon.legacy1.unit1");
    expect(first.stdout).toContain("sigo computer link");
    expect(first.stdout).toContain("sigo device approve");

    // Second run is idempotent: succeeds cleanly when no legacy service remains.
    const second = runSigoCapture(env, ["update", "--bootstrap"]);
    expect(second.code, second.output).toBe(0);
    expect(readdirSync(dir).filter((entry) => entry.startsWith("sh.sigo.daemon."))).toEqual([]);
    expect(existsSync(rustSiblingFile)).toBe(true);

    // Computer quota is unchanged by cutover installation.
    const afterCutover = await listComputers();
    expect(afterCutover).toHaveLength(beforeCutover.length);
    expect(afterCutover[0]?.id).toBe(beforeCutover[0]?.id);
  } finally {
    await started.service.dispose();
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

const updateLine = z.looseObject({ schemaVersion: z.literal(1), type: z.string() });

test("bootstrap owns the launchd service, replaces other holders, and respects a service turned off", async () => {
  test.skip(
    process.env.SIGO_TEST_USER_SERVICES !== "1" || process.platform !== "darwin",
    "Requires a launchd user session (SIGO_TEST_USER_SERVICES=1). systemd cannot use a private HOME.",
  );
  test.setTimeout(150_000);

  const root = realpathSync(mkdtempSync(join("/tmp", "sigo-boot-")));
  const home = join(root, "home");
  const state = join(home, ".sigo-host");
  mkdirSync(state, { recursive: true, mode: 0o700 });
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    SIGO_STATE_DIR: state,
    SIGO_SERVICE_ORIGIN: "http://127.0.0.1:1",
    SIGO_BOOTSTRAP_SERVICE: "1",
  };
  const service = (action: string) => {
    const result = runSigoCapture(env, ["daemon", action, "--json"]);
    expect(result.code, result.output).toBe(0);
    return serviceOutput.parse(JSON.parse(result.stdout));
  };
  // A rollback waits for two daemons, so this needs longer than `runSigoCapture` gives.
  const bootstrap = (overrides: NodeJS.ProcessEnv = {}) => {
    const { status, stdout, stderr } = spawnSync(
      compiledSigo(),
      ["update", "--bootstrap", "--json"],
      { env: { ...env, ...overrides }, encoding: "utf8", timeout: 60_000 },
    );
    const lines = stdout
      .trim()
      .split("\n")
      .map((line) => updateLine.parse(JSON.parse(line)));
    const output = stdout + stderr;
    return { code: status, output, stages: lines.map((line) => line.stage), last: lines.at(-1) };
  };
  const answeringPid = () => {
    const { stdout } = runSigoCapture(env, ["status", "--json"]);
    return z.object({ holder: z.object({ pid: z.number() }).nullable() }).parse(JSON.parse(stdout))
      .holder?.pid;
  };

  const { label } = service("status");
  const domain = `gui/${process.getuid?.()}`;
  // The label follows the state directory. The daily Host daemon must never share it.
  expect(existsSync(join(homedir(), "Library", "LaunchAgents", `${label}.plist`))).toBe(false);
  let stray: ReturnType<typeof runHostDaemon> | undefined;
  try {
    stray = runHostDaemon({ ...env, HC_SOCKET: join(root, "missing.sock") }, 15_000);
    await stray.origin;

    const first = bootstrap();
    expect(first.code, first.output).toBe(0);
    expect(first.stages).toContain("starting");
    expect(first.last).toMatchObject({ type: "runtime_update", active: true, service: "running" });
    const running = service("status");
    expect(running).toMatchObject({ installed: true, state: "running" });
    expect(running.pid).toBeGreaterThan(0);
    await expect.poll(answeringPid).toBe(running.pid);

    // The current version stays as it is.
    const second = bootstrap();
    expect(second.last).toMatchObject({ changed: false, active: true, service: "running" });
    expect(service("status").pid).toBe(running.pid);

    // The service starts this executable without the override, so the candidate reports another
    // version than the one selected and cannot pass.
    const failed = bootstrap({ SIGO_RUNTIME_RELEASE_VERSION: "0.2.0" });
    expect(failed.code, failed.output).toBe(1);
    expect(failed.stages).toContain("rolling_back");
    expect(failed.last).toMatchObject({ type: "error", error: { code: "update_rolled_back" } });
    const restored = service("status");
    expect(restored.state).toBe("running");
    await expect.poll(answeringPid).toBe(restored.pid);

    expect(service("stop").state).toBe("turned_off");
    // launchd refuses to load a disabled service, which is what happens at the next sign-in.
    const definition = join(home, "Library", "LaunchAgents", `${label}.plist`);
    const login = spawnSync("/bin/launchctl", ["bootstrap", domain, definition]);
    expect(login.status).not.toBe(0);
    const updated = bootstrap();
    expect(updated.code, updated.output).toBe(0);
    expect(updated.last).toMatchObject({ active: false, service: "turned_off" });
    expect(service("status").state).toBe("turned_off");

    expect(service("start").state).toBe("running");
  } finally {
    service("uninstall");
    await stray?.stop();
    rmSync(root, { recursive: true, force: true });
  }
  const disabled = execFileSync("/bin/launchctl", ["print-disabled", domain], { encoding: "utf8" });
  expect(disabled).not.toContain(`"${label}" => disabled`);
});

test("native user manager runs, stops, unregisters legacy TS services, and cleans up independent Host daemon services", async () => {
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
  const store = join(home, ".sigo-host", "runtime");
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
    mkdirSync(dirname(store), { recursive: true, mode: 0o700 });
    mkdirSync(store, { mode: 0o700 });
    ownsFixture = true;
    mkdirSync(release, { recursive: true, mode: 0o700 });
    copyFileSync(compiledSigo(), executable);
    chmodSync(executable, 0o755);
    if (process.platform === "darwin")
      execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", executable]);
    symlinkSync("versions/0.0.0-ci", join(store, "current"));

    // Stage a legacy sh.sigo.daemon.* unit to prove daemon install unregisters it idempotently.
    const { dir: svcDir, ext: svcExt } = legacyServiceDir(home);
    mkdirSync(svcDir, { recursive: true, mode: 0o700 });
    const legacyDef = join(svcDir, `sh.sigo.daemon.oldts.service${svcExt}`);
    writeFileSync(legacyDef, "# legacy\n", { mode: 0o600 });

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
      writeTestLaunchAgent({
        home,
        stateDirectory: first,
        label: initial.label,
        serviceOrigin,
      });
    }
    const a = service(first, "install");
    expect(a.label.startsWith("sh.sigo.host.")).toBe(true);
    expect(existsSync(legacyDef)).toBe(false);
    // Installing a second time is idempotent and leaves only sh.sigo.host.* units.
    const aRepeat = service(first, "install");
    expect(aRepeat.label).toBe(a.label);
    expect(readdirSync(svcDir).filter((entry) => entry.startsWith("sh.sigo.daemon."))).toEqual([]);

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
      writeTestLaunchAgent({
        home,
        stateDirectory: second,
        label: service(second, "status").label,
        serviceOrigin,
      });
    }
    const b = service(second, "install");
    const otherPid = await processFor(second);
    expect(a.label).not.toBe(b.label);
    expect(originalPid).not.toBe(otherPid);

    await expect.poll(() => service(first, "logs").text).toMatch(/Listening on .*daemon\.sock/);
    expect(service(first, "logs").text).not.toContain("open within");

    expect(service(alias, "stop")).toMatchObject({ installed: true, state: "turned_off" });
    await gone(originalPid);
    expect(service(second, "status")).toMatchObject({ state: "running", pid: otherPid });

    service(first, "start");
    const restartedPid = await processFor(first);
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
