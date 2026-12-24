import { spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { compiledSigo } from "./host-daemon-fixture.ts";
import { withComputers } from "./remote-computer-fixture.ts";

// `sigo computer connect` in a terminal waits for the other Computer, whose owner stored no New-device approval
// choice. Every ending of the wait prints a result and the next command.

const list = z.object({
  policy: z.enum(["trust", "approve"]),
  pending: z.array(z.object({ deviceId: z.string(), code: z.string() })),
});
const pty = fileURLToPath(new URL("./cli-attach-pty.py", import.meta.url));

type Computers = Parameters<Parameters<typeof withComputers>[0]>[0];

function requests({ run, to }: Computers) {
  const listed = run(to, "device", "list");
  expect(listed.code, listed.output).toBe(0);
  return list.parse(JSON.parse(listed.stdout));
}

/** Runs `connect` in a PTY, as a person does, and waits until it shows the code of the pending request. */
async function connectInTerminal(computers: Computers) {
  const { from, id, clientEnv } = computers;
  const child = spawn("python3", [pty, "--stderr-tty", compiledSigo(), "computer", "connect", id], {
    env: clientEnv(from),
    stdio: ["pipe", "pipe", "inherit"],
  });
  const exited = once(child, "exit");
  // A command can arrive after the process ended.
  child.stdin.on("error", () => {});
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    output += chunk;
  });
  await expect.poll(() => output, { timeout: 20_000 }).toContain("Verification code: ");
  const [request] = requests(computers).pending;
  if (!request) throw new Error("The Computer has no pending request.");
  expect(output).toContain(`Verification code: ${request.code}`);
  expect(output).toContain("sigo device approve");
  return {
    request,
    output: () => output,
    send: (command: string) => child.stdin.write(`${command}\n`),
    /** Exit code, or `null` after ending a command that did not finish by itself. */
    async code() {
      const timer = setTimeout(() => child.stdin.end(), 30_000);
      const [code] = z.tuple([z.number().nullable(), z.unknown()]).parse(await exited);
      clearTimeout(timer);
      return code;
    },
  };
}

test.beforeEach(() => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated herdr-core.");
  test.setTimeout(120_000);
});

test("connect waits in a terminal and continues when the Computer approves", async () => {
  await withComputers(async (computers) => {
    expect(requests(computers)).toEqual({ policy: "approve", pending: [] });
    const waiting = await connectInTerminal(computers);
    try {
      const { run, to } = computers;
      expect(run(to, "device", "approve", waiting.request.deviceId, "--yes").code).toBe(0);
      expect(await waiting.code(), waiting.output()).toBe(0);
      expect(requests(computers).pending).toEqual([]);
    } finally {
      waiting.send("stop");
    }
  });
});

test("connect ends with a next step when the Computer denies, and Ctrl-C keeps the request", async () => {
  await withComputers(async (computers) => {
    const { run, from, to, id } = computers;
    const stopped = await connectInTerminal(computers);
    // Ctrl-C.
    stopped.send("interrupt");
    expect(await stopped.code(), stopped.output()).toBe(6);
    expect(stopped.output()).toContain("Stopped waiting.");
    expect(stopped.output()).toContain(`sigo computer connect ${id}`);
    expect(requests(computers).pending).toEqual([stopped.request]);

    const denied = await connectInTerminal(computers);
    expect(denied.request).toEqual(stopped.request);
    expect(run(to, "device", "deny", denied.request.deviceId, "--yes").code).toBe(0);
    expect(await denied.code(), denied.output()).not.toBe(0);
    expect(denied.output()).toContain("sigo device restore");

    expect(run(to, "device", "restore", denied.request.deviceId, "--yes").code).toBe(0);
    const again = run(from, "computer", "connect", id);
    expect(again.code, again.output).toBe(6);
  });
});

test("connect shows a new code after expiry and reports a lost connection", async () => {
  await withComputers(async (computers) => {
    const { to, id, stopDestination } = computers;
    const waiting = await connectInTerminal(computers);
    try {
      const database = new DatabaseSync(join(String(to.SIGO_STATE_DIR), "access.sqlite"));
      database.exec("PRAGMA busy_timeout = 5000");
      database.exec("UPDATE pending_approvals SET expires_at = 1");
      database.close();
      await expect.poll(waiting.output, { timeout: 20_000 }).toContain("New verification code: ");
      const [renewed] = requests(computers).pending;
      expect(renewed?.code).not.toBe(waiting.request.code);
      expect(waiting.output()).toContain(`New verification code: ${renewed?.code}`);

      await stopDestination();
      expect(await waiting.code(), waiting.output()).not.toBe(0);
      expect(waiting.output()).toMatch(/offline|reach/i);
      expect(waiting.output()).toContain(`sigo computer`);
      expect(waiting.output()).not.toContain(`${id} connected`);
    } finally {
      waiting.send("stop");
    }
  });
});
