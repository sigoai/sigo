import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { Access } from "@sigo/access/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { startHostDaemon, unlinkedNotice, type HostDaemonStart } from "../src/daemon.ts";
import {
  approvalRequestNotice,
  newDeviceNotice,
  runDevicesCommand,
} from "../src/devices-command.ts";

const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const HAN = /\p{Script=Han}/u;

let root: string;
let server: Server | undefined;
const started: HostDaemonStart[] = [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-cli-copy-"));
});

afterEach(async () => {
  for (const result of started.splice(0))
    if (result.kind === "started") await result.hostDaemon.stop();
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
  rmSync(root, { recursive: true, force: true });
});

async function runMainAsync(args: string[], env: NodeJS.ProcessEnv = {}) {
  const child = spawn(process.execPath, ["--conditions=@sigo/source", main, ...args], {
    env: {
      PATH: process.env.PATH,
      HOME: root,
      XDG_RUNTIME_DIR: root,
      XDG_STATE_HOME: root,
      SIGO_STATE_DIR: join(root, "state"),
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    output += chunk;
  });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    output += chunk;
  });
  const [code] = (await once(child, "exit")) as [number | null];
  return { code, output };
}

function runMain(args: string[], env: NodeJS.ProcessEnv = {}) {
  const result = spawnSync(process.execPath, ["--conditions=@sigo/source", main, ...args], {
    env: {
      PATH: process.env.PATH,
      HOME: root,
      XDG_RUNTIME_DIR: root,
      XDG_STATE_HOME: root,
      SIGO_STATE_DIR: join(root, "state"),
      ...env,
    },
    encoding: "utf8",
    timeout: 15_000,
  });
  return { code: result.status, output: result.stdout + result.stderr };
}

function captureDevicesCommand(stateDirectory: string, args: string[]) {
  const lines: string[] = [];
  const log = vi.spyOn(console, "log").mockImplementation((...parts: unknown[]) => {
    lines.push(parts.map(String).join(" "));
  });
  const error = vi.spyOn(console, "error").mockImplementation((...parts: unknown[]) => {
    lines.push(parts.map(String).join(" "));
  });
  try {
    const code = runDevicesCommand(stateDirectory, args);
    return { code, output: lines.join("\n") };
  } finally {
    log.mockRestore();
    error.mockRestore();
  }
}

async function drain(request: IncomingMessage) {
  for await (const chunk of request) void chunk;
}

function sendJson(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body));
}

async function startFakeLoginService(
  tokenReply: { status: number; body: unknown },
  registerReply: { status: number; body: unknown } = {
    status: 200,
    body: { environmentId: "env-1" },
  },
) {
  server = createServer((request, response) => {
    void drain(request).then(() => {
      const origin = `http://${request.headers.host}`;
      switch (request.url) {
        case "/api/auth/device/code":
          return sendJson(response, 200, {
            device_code: "dev-code-1",
            user_code: "ABCD2345",
            verification_uri: `${origin}/device`,
            verification_uri_complete: `${origin}/device?user_code=ABCD2345`,
            expires_in: 600,
            interval: 1,
          });
        case "/api/auth/device/token":
          return sendJson(response, tokenReply.status, tokenReply.body);
        case "/api/auth/get-session":
          return sendJson(response, 200, {
            user: { id: "acct-1", name: "Ada Lovelace", email: "ada@example.test" },
            session: { expiresAt: new Date(Date.now() + 60_000).toISOString() },
          });
        case "/v1/account/environments":
          return sendJson(response, registerReply.status, registerReply.body);
        case "/api/auth/sign-out":
          return sendJson(response, 200, { success: true });
        default:
          return sendJson(response, 404, {});
      }
    });
  });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing fake service port.");
  return `http://127.0.0.1:${address.port}`;
}

describe("Host daemon CLI English copy", () => {
  test("help, missing command, unknown command, status, and open output English only", () => {
    const help = runMain(["help"]);
    expect(help.code).toBe(0);
    expect(help.output).toContain("Usage: sigo <command>");
    expect(help.output).not.toMatch(HAN);

    const noArgs = runMain([]);
    expect(noArgs.code).toBe(1);
    expect(noArgs.output).toContain("Usage: sigo <command>");
    expect(noArgs.output).not.toMatch(HAN);

    const unknown = runMain(["bogus"]);
    expect(unknown.code).toBe(1);
    expect(unknown.output).toContain("Unknown command: bogus");
    expect(unknown.output).not.toMatch(HAN);

    const status = runMain(["status"]);
    expect(status.code).toBe(0);
    expect(status.output).toContain("This computer is not linked to an account.");
    expect(status.output).toContain("Computer service is not running.");
    expect(status.output).not.toMatch(HAN);

    const open = runMain(["open", "--print"]);
    expect(open.code).toBe(1);
    expect(open.output).toContain("Computer service is not running.");
    expect(open.output).not.toMatch(HAN);
  });

  test("sigo start already_running and sigo status report holder in English", async () => {
    const stateDirectory = join(root, "state");
    const held = await startHostDaemon({
      host: "desktop",
      stateDirectory,
      coreSockets: [join(root, "missing-core.sock")],
      port: 0,
    });
    started.push(held);
    expect(held.kind).toBe("started");

    const second = runMain(["start"]);
    expect(second.code).toBe(1);
    expect(second.output).toContain(
      `Computer service is already running on this computer: Desktop app (PID ${process.pid},`,
    );
    expect(second.output).not.toMatch(HAN);

    const status = runMain(["status"]);
    expect(status.code).toBe(0);
    expect(status.output).toContain(
      `Computer service is running: Desktop app (PID ${process.pid},`,
    );
    expect(status.output).not.toMatch(HAN);
  });

  test("sigo login prints Device code (not Verification code) and English outcome", async () => {
    const origin = await startFakeLoginService({
      status: 200,
      body: { access_token: "tok-1", token_type: "Bearer" },
    });
    const linked = await runMainAsync(["login"], { SIGO_SERVICE_ORIGIN: origin });
    expect(linked.code).toBe(0);
    expect(linked.output).toContain("Device code ABCD-2345");
    expect(linked.output).not.toContain("Verification code");
    expect(linked.output).toContain("This computer is linked to account Ada Lovelace");
    expect(linked.output).not.toMatch(HAN);
  });

  test("sigo login expired and denied report English Device code errors", async () => {
    const expiredOrigin = await startFakeLoginService({
      status: 400,
      body: { error: "expired_token" },
    });
    const expired = await runMainAsync(["login"], { SIGO_SERVICE_ORIGIN: expiredOrigin });
    expect(expired.code).toBe(1);
    expect(expired.output).toContain("Device code expired.");
    expect(expired.output).not.toMatch(HAN);

    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    server = undefined;

    const deniedOrigin = await startFakeLoginService({
      status: 400,
      body: { error: "access_denied" },
    });
    const denied = await runMainAsync(["login"], { SIGO_SERVICE_ORIGIN: deniedOrigin });
    expect(denied.code).toBe(1);
    expect(denied.output).toContain("Sign-in was denied.");
    expect(denied.output).not.toMatch(HAN);
  });

  test("daemon notices and sigo devices commands use Verification code and English copy", () => {
    const approvalNotice = approvalRequestNotice({
      deviceId: "abcdef1234567890",
      name: "Pixel 8",
      kind: "phone",
      code: "K7QM-2XFD",
      expiresAt: Date.now() + 600_000,
    });
    expect(approvalNotice).toContain("Pixel 8 (phone)");
    expect(approvalNotice).toContain("Verification code: K7QM-2XFD");
    expect(approvalNotice).not.toContain("Device code");
    expect(approvalNotice).not.toMatch(HAN);

    const unnamedApproval = approvalRequestNotice({
      deviceId: "abcdef1234567890",
      name: null,
      kind: null,
      code: "K7QM-2XFD",
      expiresAt: Date.now() + 600_000,
    });
    expect(unnamedApproval).toContain("An unnamed device");
    expect(unnamedApproval).not.toMatch(HAN);

    const newNotice = newDeviceNotice({
      id: "abcdef1234567890",
      label: { name: "iPad Air", kind: "tablet" },
    });
    expect(newNotice).toContain("New device connected: iPad Air (tablet)");
    expect(newNotice).not.toMatch(HAN);

    const unlinked = unlinkedNotice("https://sigo.example", 2);
    expect(unlinked).toContain("Account unlinked:");
    expect(unlinked).toContain("2 trusted devices");
    expect(unlinked).not.toMatch(HAN);

    const stateDirectory = join(root, "devices-state");
    const emptyList = captureDevicesCommand(stateDirectory, []);
    expect(emptyList.code).toBe(0);
    expect(emptyList.output).toContain("New-device approval: off");
    expect(emptyList.output).toContain("No devices can access this computer yet.");
    expect(emptyList.output).not.toMatch(HAN);

    const on = captureDevicesCommand(stateDirectory, ["approval", "on"]);
    expect(on.code).toBe(0);
    expect(on.output).toContain("New-device approval enabled");
    expect(on.output).not.toMatch(HAN);

    const off = captureDevicesCommand(stateDirectory, ["approval", "off"]);
    expect(off.code).toBe(0);
    expect(off.output).toContain("New-device approval disabled");
    expect(off.output).not.toMatch(HAN);

    const badUsage = captureDevicesCommand(stateDirectory, ["unknown"]);
    expect(badUsage.code).toBe(1);
    expect(badUsage.output).toContain("Usage: sigo devices");
    expect(badUsage.output).not.toMatch(HAN);

    const notFound = captureDevicesCommand(stateDirectory, ["revoke", "123456"]);
    expect(notFound.code).toBe(1);
    expect(notFound.output).toContain("No device matching 123456");
    expect(notFound.output).not.toMatch(HAN);

    const access = new Access(stateDirectory);
    access.close();
  });
});
