import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { startCoreFaultProxy } from "../../tests/core-fault-fixture.ts";
import {
  cleanUp,
  coreRpc,
  layoutRpc,
  readProbe,
  seedSinglePaneSpace,
} from "../../tests/core-fixture.ts";
import { launchNativeDesktop } from "../../tests/desktop-native-fixture.ts";
import { withDisplayLock } from "./lib/device-lock.ts";
import { ensureDesktopDriverBinary } from "./lib/native-driver.ts";
import { DEFAULT_MAX_LOAD, readLoad1, startQuietSampler } from "./lib/quiet-guard.ts";

const [product, load, count, display, output, executable, host] = process.argv.slice(2);
const countPerAxis = Number(count);
if (
  !["sigo", "herdr"].includes(product) ||
  !["idle", "output"].includes(load) ||
  !Number.isSafeInteger(countPerAxis) ||
  countPerAxis < 1 ||
  !/^\d+$/.test(display ?? "") ||
  !output ||
  !executable ||
  (product === "sigo" && !host)
) {
  throw new Error(
    "Usage: node tooling/bench/desktop-nsh/pane-latency.mjs <sigo|herdr> <idle|output> <trials-per-axis-and-action> <display-id> <output> <app-executable> [optimized-host]",
  );
}

let interrupted;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    interrupted = signal;
  });
}
function checkInterrupted() {
  if (interrupted) throw new Error(`Interrupted by ${interrupted}.`);
}

const repo = process.cwd();
const folder = resolve(output);
mkdirSync(folder, { recursive: true });
if (existsSync(join(folder, "configuration.json")))
  throw new Error("Choose a fresh output folder.");
const appBinary = resolve(executable);
const wireDiagnostic = process.env.SIGO_BENCH_PANE_WIRE === "1";
const roiCapture = process.env.SIGO_BENCH_PANE_ROI === "1";
const requireReady = process.env.SIGO_BENCH_PANE_REQUIRE_READY === "1";
const nativeTrace = process.env.SIGO_BENCH_APPKIT_TRACE === "1";
const requireQuiet = process.env.SIGO_BENCH_PANE_QUIET === "1";
if (wireDiagnostic && product !== "sigo") throw new Error("Wire diagnostics require Sigo.");
const hostBinary = host && resolve(host);
const hc = process.env.SIGO_TEST_HC;
if (!hc?.startsWith("/") || basename(hc) !== "hc" || !existsSync(hc))
  throw new Error("Set SIGO_TEST_HC to the absolute pinned hc executable.");

const driver = ensureDesktopDriverBinary();
const text = (command, args, options = {}) =>
  execFileSync(command, args, { encoding: "utf8", timeout: 15_000, ...options }).trim();
const native = (...args) => text(driver, args.map(String));
const isolated = (command, ...args) =>
  text("bash", [join(repo, "tooling/accept/isolated-core.sh"), command, ...args], {
    env: { ...process.env, PATH: `${dirname(hc)}:${process.env.PATH}`, SHELL: "/bin/zsh" },
  });
const git = (...args) => text("git", args);
const now = () => Number(process.hrtime.bigint()) / 1e9;

async function waitFor(read, label, timeout = 10_000, interval = 12) {
  const deadline = now() + timeout / 1000;
  while (now() < deadline) {
    checkInterrupted();
    const result = await read();
    if (result) return result;
    await delay(interval);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

const append = (path, value) => appendFileSync(path, JSON.stringify(value) + "\n");

async function launchHerdr(env, anchorCommand) {
  const home = join(env.HOME, "herdr-app");
  mkdirSync(home);
  writeFileSync(
    join(home, "settings.json"),
    JSON.stringify({ updates: "off", telemetry: false, core: hc }),
  );
  writeFileSync(
    join(home, "keys.json"),
    JSON.stringify({
      global: {
        "cmd-d": "pane.split:right",
        "cmd-shift-d": "pane.split:down",
        "cmd-w": "pane.close",
      },
    }),
  );
  writeFileSync(join(home, "shared.json"), JSON.stringify({ "frame.welcomed": "skipped" }));
  const appEnv = { ...env, HERDR_APP_HOME: home, HERDR_APP_NO_UPDATE: "1" };
  const child = spawn(appBinary, [], {
    cwd: env.HOME,
    env: appEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = once(child, "exit");
  child.stdout.on("data", (data) => appendFileSync(join(folder, "app.log"), data));
  child.stderr.on("data", (data) => appendFileSync(join(folder, "app.log"), data));
  const cli = (...args) =>
    JSON.parse(text(appBinary, args, { cwd: env.HOME, env: appEnv, timeout: 3000 }));
  const close = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGTERM");
    await Promise.race([exited, delay(2000)]);
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
      await exited;
    }
  };
  try {
    await waitFor(() => existsSync(join(home, "herdr-app.sock")), "Herdr control socket");
    const args = [
      "do",
      "space.new",
      JSON.stringify({ name: "Pane latency", folder: env.HOME, argv: anchorCommand }),
    ];
    await waitFor(() => {
      try {
        return cli(...args);
      } catch (error) {
        if (String(error.stdout).includes("layout is unavailable")) return null;
        throw error;
      }
    }, "Herdr's isolated layout");
    writeFileSync(
      join(folder, "herdr-initial.json"),
      JSON.stringify({ status: cli("status"), layout: cli("ls") }, null, 2),
    );
    return { pid: child.pid, client: undefined, close };
  } catch (error) {
    await close();
    throw error;
  }
}

async function run() {
  if (Number(native("idle")) < 20)
    throw new Error("Recent keyboard activity. Wait for an idle display.");
  const cadence = JSON.parse(native("display-cadence", display));
  const width = 1280;
  const height = 900;
  if (cadence.width < width || cadence.height < height + 64)
    throw new Error("Select a display with room for the test window.");
  const x = Math.round(cadence.x + (cadence.width - width) / 2);
  const y = Math.round(cadence.y + (cadence.height - height) / 2);
  const loadBefore = readLoad1();
  if (requireQuiet && loadBefore > DEFAULT_MAX_LOAD) {
    throw new Error(
      `Load average ${loadBefore} exceeds the quiet-machine threshold ${DEFAULT_MAX_LOAD}.`,
    );
  }
  const root = isolated("up");
  let session;
  let proxy;
  let quietSampler;
  try {
    const env = {
      ...process.env,
      HOME: root,
      CFFIXED_USER_HOME: root,
      ZDOTDIR: root,
      SHELL: "/bin/zsh",
      XDG_RUNTIME_DIR: root,
      XDG_CONFIG_HOME: root,
      XDG_STATE_HOME: root,
      XDG_DATA_HOME: root,
      XDG_CACHE_HOME: root,
      SIGO_STATE_DIR: join(root, "state"),
    };
    const coreEnv = text("bash", [
      "-c",
      '. "$1/env.sh" && printf "%s\\n%s\\n" "$HC_SOCKET" "$HC_SESSION"',
      "pane-bench",
      root,
    ]).split("\n");
    const [socket, coreSession] = coreEnv;
    if (!socket.startsWith(`${root}/`) || !coreSession)
      throw new Error("Expected an isolated core socket.");
    env.HC_SOCKET = socket;
    env.HC_SESSION = coreSession;
    delete env.HC_TERMINAL_ID;
    delete env.HC_TERMINAL_SOCKET;
    delete env.HC_SCOPE;
    const hcExec = (...args) => text(hc, args, { env, cwd: root });
    const anchor = join(root, "anchor.sock");
    const anchorCommand = ["python3", join(repo, "docs/prototypes/dual-viewer/probe.py"), anchor];
    if (load === "output") anchorCommand.push("scene-live", "0");
    const proofPath = join(root, "shell-proof.tsv");
    writeFileSync(
      join(root, ".zshrc"),
      `
zmodload zsh/datetime
PROMPT=$'%F{magenta}PANE_READY> %f'
bench_line_init() {
  BUFFER=exit
  CURSOR=4
  print -r -- "line-init\t$$\t$EPOCHREALTIME\t$COLUMNS\t$LINES" >> "${proofPath}"
}
bench_input() {
  print -r -- "input\t$$\t$EPOCHREALTIME\t$COLUMNS\t$LINES" >> "${proofPath}"
}
bench_exit() {
  print -r -- "exit\t$$\t$EPOCHREALTIME\t$COLUMNS\t$LINES" >> "${proofPath}"
}
zle -N zle-line-init bench_line_init
zle -N bench_input
bindkey '^G' bench_input
zshexit_functions+=(bench_exit)
`,
    );
    if (product === "sigo") {
      const receipt = JSON.parse(
        hcExec(
          "run",
          "--bg",
          "--no-parent",
          "--no-notify",
          "--name",
          "pane-anchor",
          ...anchorCommand,
        ),
      );
      await seedSinglePaneSpace(socket, receipt.address);
      const timings = [];
      if (wireDiagnostic) {
        proxy = await startCoreFaultProxy(socket, join(root, "wire.sock"), (event) =>
          timings.push(event),
        );
      }
      session = await launchNativeDesktop(root, {
        executablePath: appBinary,
        coreSocket: proxy?.socketPath ?? socket,
        env: {
          CFFIXED_USER_HOME: root,
          ZDOTDIR: root,
          SHELL: "/bin/zsh",
          SIGO_HOST_DAEMON_BIN: hostBinary,
          SIGO_MANAGE_HOST_DAEMON: "1",
          // The benchmark measures a shown window and brings it to the front itself.
          SIGO_AUTOMATION_HEADLESS: undefined,
          ...(nativeTrace && { SIGO_BENCH_APPKIT_TRACE: "1" }),
        },
      });
      if (wireDiagnostic) session.wireTimings = timings;
    } else {
      session = await launchHerdr(env, anchorCommand);
    }
    const pid = session.pid;
    await waitFor(() => native("winlist", pid), "visible benchmark window");
    await waitFor(() => existsSync(anchor), "anchor probe");
    if (Number(native("idle")) < 20) throw new Error("Keyboard activity before window activation.");
    native("activate", pid);
    native("move-resize", pid, x, y, width, height);
    await delay(650);
    const window = native("winlist", pid);
    if (!window.includes(`\t${x},${y},${width},${height}\t`)) {
      throw new Error(`Window bounds differ from the requested benchmark display: ${window}`);
    }
    const inputTime = Date.now();
    let lastKey = 0;
    function key(code, modifiers = "") {
      checkInterrupted();
      const idle = Number(native("idle"));
      if (
        idle < Math.min(15, (Date.now() - inputTime) / 1000 - 0.15) &&
        idle < now() - lastKey - 0.15
      ) {
        throw new Error("Unrelated keyboard activity during the benchmark.");
      }
      const result = native("guarded-key", pid, code, modifiers);
      const time = Number(/keydown_host=([\d.]+)/.exec(result)?.[1]);
      if (!Number.isFinite(time)) throw new Error(`Missing key timestamp: ${result}`);
      lastKey = time;
      return time;
    }
    const coreStatus = JSON.parse(hcExec("server", "status", "--json"));
    quietSampler = startQuietSampler({
      roles: { appPids: [pid], corePids: [coreStatus.pid] },
      ruleMode: load === "idle" ? "strict" : "flood-aware",
      intervalMs: 10_000,
      initialLoadBefore: loadBefore,
    });
    writeFileSync(
      join(folder, "configuration.json"),
      JSON.stringify(
        {
          product,
          load,
          countPerAxis,
          cadence,
          window,
          loadBefore,
          architecture: process.arch,
          system: text("sw_vers", []),
          model: text("sysctl", ["-n", "hw.model"]),
          source: git("rev-parse", "HEAD"),
          treeStatus: git("status", "--short"),
          binaries: text("shasum", [
            "-a",
            "256",
            hc,
            appBinary,
            ...(hostBinary ? [hostBinary] : []),
            driver,
          ]),
          core: coreStatus,
          appVersion: text("/usr/libexec/PlistBuddy", [
            "-c",
            "Print :CFBundleShortVersionString",
            resolve(appBinary, "../../Info.plist"),
          ]),
          hostVersion: hostBinary && text(hostBinary, ["version"]),
          secureInput: native("secure-input"),
          inputSource: native("input-source"),
          wireDiagnostic,
          nativeTrace,
          capture: roiCapture ? "sparse BGRA regions" : "complete PNG frames",
          actionStart: requireReady ? "observed shell plus confirmed layout" : "fixed delay",
          profile:
            product === "sigo"
              ? "optimized NSH automation app and release Host"
              : "official installed app",
          shell: text("/bin/zsh", ["--version"]),
          workload: anchorCommand,
          prompt: "PANE_READY>",
          shellReadyProof: "zle-line-init, Ctrl+G widget, and zshexit with shell PID and grid",
          injection: "foreground-guarded CGEvent HID virtual keycodes",
          keys: {
            right: "Cmd+D",
            down: "Cmd+Shift+D",
            close: "Cmd+W",
            input: "Ctrl+G",
            exit: "Return",
          },
          refreshSampling:
            "CVDisplayLink actual period, ScreenCaptureKit complete frames, displayTime and PTS",
        },
        null,
        2,
      ),
    );
    const list = async () =>
      (await coreRpc(socket, "terminal.list", { all: true })).result.terminals;
    const readDoc = async () => (await layoutRpc(socket, "doc.get")).result;
    const initial = new Set((await list()).map(({ address }) => address));
    const probe = await readProbe(anchor);
    const captureMs = requireReady ? 2400 : 1650;
    const fps = Math.ceil(1000 / cadence.actual_ms) + 1;
    const frames = join(folder, "frames");
    mkdirSync(frames);
    for (let n = -4; n < countPerAxis * 4; n++) {
      checkInterrupted();
      const warmup = n < 0;
      const axis = n % 2 === 0 ? "right" : "down";
      const action = Math.floor((n + 4) / 2) % 2 === 0 ? "exit" : "close";
      const trial = {
        n,
        warmup,
        axis,
        action,
        load: readLoad1(),
        anchorBefore: await readProbe(anchor),
      };
      const captureFolder = join(frames, String(n));
      const capturer = spawn(
        driver,
        [
          "capture-frames",
          String(pid),
          String(captureMs),
          String(fps),
          captureFolder,
          "--display-timing",
          ...(roiCapture ? ["--pane-roi", axis, product === "sigo" ? "270" : "260"] : []),
        ],
        { stdio: ["ignore", "pipe", "inherit"] },
      );
      const ended = once(capturer, "exit");
      const observation = new AbortController();
      let observe;
      try {
        const [ready] = await Promise.race([once(capturer.stdout, "data"), ended]);
        if (!String(ready).includes("capture_ready"))
          throw new Error("ScreenCaptureKit failed to start.");
        const version = (await readDoc()).version;
        const clockBefore = now();
        trial.clock = { wallMs: Date.now(), hostBefore: clockBefore, hostAfter: now() };
        await delay(100 + (((n + 4) * 13) % 51));
        trial.split = key(2, axis === "right" ? "cmd" : "cmd,shift");
        observe = (async () => {
          while (!observation.signal.aborted) {
            const live = await list();
            const started = live.find(({ address }) => !initial.has(address));
            if (started && !trial.terminal) {
              trial.terminal = {
                address: started.address,
                pid: started.pid,
                cwd: started.cwd,
                at: now(),
              };
            }
            if (trial.terminal && started?.pid) trial.terminal.pid = started.pid;
            if (trial.terminal && started?.state === "finished" && !trial.finished) {
              trial.finished = {
                at: now(),
                reason: started.reason,
                code: started.exit_code,
                signal: started.signal,
              };
            }
            const doc = await readDoc();
            if (doc.version > version && !trial.sharedLayout) {
              trial.sharedLayout = { at: now(), version: doc.version };
            }
            if (session.client && !trial.ready) {
              const view = await session.client.layoutSnapshot();
              if (view.waitingPaneIds?.length && !trial.preview) trial.preview = now();
              const pane = view.panes.find(({ terminalId }) => terminalId === started?.address);
              if (
                pane &&
                (await session.client.paneMetrics(pane.paneId)).controlState === "Controlled"
              ) {
                trial.ready = now();
              }
            }
            await delay(10);
          }
        })().catch((error) => {
          trial.observationError = String(error);
        });
        if (requireReady) {
          const actionDeadline = now() + 1.1;
          while (now() < actionDeadline) {
            checkInterrupted();
            const pid = trial.terminal?.pid;
            const initialized =
              pid &&
              existsSync(proofPath) &&
              readFileSync(proofPath, "utf8").includes(`line-init\t${pid}\t`);
            if (initialized && trial.sharedLayout && (!session.client || trial.ready)) {
              trial.actionReady = now();
              break;
            }
            await delay(12);
          }
          if (!trial.actionReady)
            trial.actionBlocked = "The intended pane was unconfirmed or not input-ready.";
        } else {
          await delay(475);
        }
        if (!trial.actionBlocked) {
          if (action === "exit") {
            trial.input = key(5, "ctrl");
            await delay(80);
            trial.collapse = key(36);
          } else {
            trial.collapse = key(13, "cmd");
          }
        }
      } catch (error) {
        trial.error = String(error);
      } finally {
        const [code] = await ended;
        observation.abort();
        await observe;
        trial.captureExitCode = code;
        const postAction =
          trial.terminal &&
          (await list()).find(({ address }) => address === trial.terminal.address);
        if (postAction) {
          trial.after = {
            state: postAction.state,
            pid: postAction.pid,
            code: postAction.exit_code,
          };
        }
        trial.anchorAfter = await readProbe(anchor);
        const shellProof = existsSync(proofPath) ? readFileSync(proofPath, "utf8").split("\n") : [];
        trial.shellProof = shellProof.filter(
          (row) => Number(row.split("\t")[1]) === trial.terminal?.pid,
        );
        if (trial.anchorAfter.pid !== probe.pid) trial.error ??= "Anchor PID changed";
        append(join(folder, "trials.jsonl"), trial);
        console.log(JSON.stringify(trial));
      }
      if (trial.error) throw new Error(trial.error);
      if (session.client) {
        const state = await session.client.layoutSnapshot();
        if (state.stagePanes?.length !== 1) {
          const pane = state.panes.find(({ terminalId }) => terminalId === trial.terminal?.address);
          if (!pane) throw new Error("Could not identify the extra pane after the trial.");
          await session.client.layoutDispatchIntent({
            type: "closePane",
            paneId: pane.paneId,
            disposition: "keep",
          });
          await waitFor(
            async () => (await session.client.layoutSnapshot()).stagePanes?.length === 1,
            "cleanup of an uncollapsed benchmark pane",
          );
          append(join(folder, "recovery.jsonl"), { n, pane: pane.paneId, at: now() });
        }
      }
      const leftovers = (await list()).filter(({ address }) => !initial.has(address));
      for (const terminal of leftovers) {
        if (terminal.state !== "finished")
          await coreRpc(socket, "terminal.kill", { terminal: terminal.address });
        await coreRpc(socket, "terminal.rm", { terminal: terminal.address });
      }
      await delay(220);
    }
  } finally {
    await cleanUp(
      async () => {
        if (quietSampler) {
          writeFileSync(
            join(folder, "quiet.json"),
            JSON.stringify(await quietSampler.stop(), null, 2),
          );
        }
      },
      () => {
        if (session?.logs) writeFileSync(join(folder, "app.log"), session.logs());
        if (session?.wireTimings) {
          writeFileSync(join(folder, "wire.json"), JSON.stringify(session.wireTimings));
        }
      },
      () => session?.close(),
      () => proxy?.stop(),
      () => isolated("down", root),
    );
  }
}

await withDisplayLock(
  {
    repoRoot: repo,
    owner: "pane-latency",
    command: `pane-latency ${product}/${load}`,
    waitSeconds: nativeTrace ? 0 : 1800,
  },
  run,
);
