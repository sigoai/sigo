// Holds a real local Relay/account protocol connection open for the SIGO-1148 mobile-attached
// idle hotspot scenario. Reads JSON commands on stdin (`snapshot`, `quit`) and prints one JSON
// line per reply; startup prints `READY {json}` with the linked Host daemon PID.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { z } from "zod";

import {
  connectIdleMobileRelayClient,
  linkIdleAccountEnvironment,
  startIdleAccountService,
  type IdleLinkedAccount,
  type IdleMobileRelayClient,
} from "./idle-mobile-fixture.ts";

const argsSchema = z.object({
  sigoBin: z.string().min(1),
  root: z.string().min(1),
  stateDir: z.string().min(1),
  coreSocket: z.string().min(1),
});

function parseArgs(argv: string[]) {
  const values = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index];
    const value = argv[index + 1];
    if (!key?.startsWith("--") || value === undefined) {
      throw new Error("Expected paired --key value arguments.");
    }
    values.set(key.slice(2), value);
  }
  return argsSchema.parse({
    sigoBin: values.get("sigo-bin"),
    root: values.get("root"),
    stateDir: values.get("state-dir"),
    coreSocket: values.get("core-socket"),
  });
}

const daemonReadySchema = z.object({ type: z.literal("daemon_ready"), socket: z.string() });

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const account = await startIdleAccountService();
  let daemonChild: ReturnType<typeof spawn> | undefined;
  let mobile: IdleMobileRelayClient | undefined;
  let disposed = false;
  const cleanup = async () => {
    if (disposed) return;
    disposed = true;
    mobile?.close();
    if (daemonChild?.pid && daemonChild.exitCode === null && daemonChild.signalCode === null) {
      daemonChild.kill("SIGTERM");
      await new Promise((resolve) => setTimeout(resolve, 300));
      if (daemonChild.exitCode === null && daemonChild.signalCode === null) {
        daemonChild.kill("SIGKILL");
      }
    }
    await account.dispose().catch(() => undefined);
  };
  try {
    let linked: IdleLinkedAccount | undefined;
    linked = await linkIdleAccountEnvironment({
      account,
      sigoBin: args.sigoBin,
      root: args.root,
      stateDir: args.stateDir,
      coreSocket: args.coreSocket,
    });
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: args.root,
      PATH: process.env.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin",
      XDG_RUNTIME_DIR: args.root,
      XDG_CONFIG_HOME: args.root,
      XDG_STATE_HOME: args.root,
      XDG_DATA_HOME: args.root,
      XDG_CACHE_HOME: args.root,
      SIGO_STATE_DIR: args.stateDir,
      HC_SOCKET: args.coreSocket,
      SIGO_SERVICE_ORIGIN: account.service.origin.origin,
      SIGO_PORT: "0",
    };
    delete env.SIGO_RELAY_ORIGIN;
    daemonChild = spawn(args.sigoBin, ["daemon", "run", "--json"], {
      cwd: args.root,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    daemonChild.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    const daemonPid = daemonChild.pid;
    if (daemonPid === undefined) throw new Error("Host daemon child has no PID.");
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      if (daemonChild.exitCode !== null || daemonChild.signalCode !== null) {
        throw new Error(`Host daemon exited early (${String(daemonChild.exitCode)}): ${stdout}`);
      }
      const ready = stdout
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => daemonReadySchema.safeParse(JSON.parse(line) as unknown))
        .find((parsed) => parsed.success);
      if (ready?.success && existsSync(join(args.stateDir, "daemon.sock"))) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    if (!existsSync(join(args.stateDir, "daemon.sock"))) {
      throw new Error(`Host daemon socket missing after startup: ${stdout}`);
    }
    mobile = await connectIdleMobileRelayClient({ account, linked });
    console.log(
      `READY ${JSON.stringify({
        daemon_pid: daemonPid,
        environment_id: linked.environmentId,
        client_kind: mobile.clientKind,
        limitation: mobile.limitation,
      })}`,
    );
    const lines = createInterface({ input: process.stdin });
    lines.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      if (trimmed === "snapshot") {
        void mobile!.ping().then((connected) => {
          console.log(JSON.stringify({ connected, rpc_requests_during_window: 0 }));
        });
        return;
      }
      if (trimmed === "quit") {
        void cleanup().then(() => process.exit(0));
      }
    });
    process.on("SIGTERM", () => {
      void cleanup().then(() => process.exit(0));
    });
    process.on("SIGINT", () => {
      void cleanup().then(() => process.exit(0));
    });
  } catch (error) {
    await cleanup();
    throw error;
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
