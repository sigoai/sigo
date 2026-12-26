import { spawn } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";

import {
  nodeProcessRunner,
  withDevMobileDeviceOwnership,
  type ProcessResult,
  type ProcessRunner,
} from "./dev-mobile-agent-device.ts";
import type { MobileTarget } from "./dev-mobile-targets.ts";

// Real-process fixture for dev-mobile signal cleanup. The parent test sends SIGINT while the
// ownership lock is held and this run callback waits on a real build-like child process.

const checkoutRoot = process.argv[2] ?? "";
const stateDir = process.argv[3] ?? "";
const lockScriptPath = process.argv[4] ?? "";
const logPath = process.argv[5] ?? "";
const childPidPath = process.argv[6] ?? "";
if (!checkoutRoot || !stateDir || !lockScriptPath || !logPath || !childPidPath) {
  throw new Error("fixture requires checkoutRoot stateDir lockScriptPath logPath childPidPath");
}

const target: MobileTarget = {
  platform: "ios",
  kind: "simulator",
  id: "SIM-INTERRUPT",
  name: "Interrupt Simulator",
  state: "Booted",
  runtime: "com.apple.CoreSimulator.SimRuntime.iOS-27-1",
};

function log(line: string): void {
  appendFileSync(logPath, `${line}\n`);
}

const runner: ProcessRunner = {
  run(command, args, options): ProcessResult {
    if (command === "bash") {
      return nodeProcessRunner.run(command, args, options);
    }
    const agentArgs = args.slice(2);
    log(agentArgs.join(" "));
    if (agentArgs[0] === "session" && agentArgs[1] === "list") {
      return {
        status: 0,
        stdout: JSON.stringify({ success: true, data: { sessions: [] } }),
        stderr: "",
      };
    }
    return { status: 0, stdout: "", stderr: "" };
  },
};

try {
  await withDevMobileDeviceOwnership({
    target,
    checkoutRoot,
    stateDir,
    lockScriptPath,
    runner,
    pid: process.pid,
    realpath: (path) => path,
    env: process.env,
    run: async ({ signal }) => {
      const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
        stdio: "ignore",
      });
      writeFileSync(childPidPath, `${child.pid ?? ""}\n`);
      await new Promise<never>((_resolve, reject) => {
        // Settle on the child's exit, as the real build runner does, so cleanup starts after it.
        child.once("exit", () => reject(new Error("build interrupted")));
        signal.addEventListener("abort", () => child.kill("SIGTERM"), { once: true });
        process.stdout.write("READY\n");
      });
      return "unreachable";
    },
  });
} catch {
  // The lifecycle re-raises the signal after cleanup; no success exit is expected.
}
