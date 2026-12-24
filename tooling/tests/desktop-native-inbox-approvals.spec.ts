import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { cleanUp, hcRunReceiptSchema, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { clickView, expectViewVisible } from "./desktop-native-ui.ts";
import { compiledSigo, runSigoCapture } from "./host-daemon-fixture.ts";

// Requests of a coding agent (SIGO-1216): a real Sigo CLI call in a real agent terminal, a real Host
// daemon, and real clicks on the row in `Needs you` and on the answer below the terminal.

const hc = process.env.SIGO_TEST_HC;

/** A coding agent that runs one command and writes down how it ended. */
const AGENT = String.raw`
import json, os, subprocess, sys, time
output, *command = sys.argv[1:]
print('\x1b]7501;state=working:app=claude-code\x1b\\', end='', flush=True)
sys.stdin.readline()
child = subprocess.run(command, capture_output=True, text=True)
with open(output + '.part', 'w') as f:
    json.dump(dict(code=child.returncode, stdout=child.stdout, stderr=child.stderr), f)
os.rename(output + '.part', output)
time.sleep(600)
`;

const receiptSchema = z.object({ code: z.number(), stdout: z.string(), stderr: z.string() });
const requestSchema = z.object({
  error: z.object({ code: z.literal("approval_required"), requestId: z.uuid() }),
});
const sidebarSchema = z.object({
  needsYouCount: z.number(),
  approvals: z.array(
    z.object({
      id: z.string(),
      state: z.string(),
      environmentId: z.string(),
      coreId: z.string(),
      terminalId: z.string(),
      agent: z.string(),
      action: z.string(),
      target: z.string(),
    }),
  ),
});

function sigoBinary(): string | undefined {
  try {
    const bin = compiledSigo();
    return existsSync(bin) ? bin : undefined;
  } catch {
    return undefined;
  }
}

test.describe("native NSH desktop operation approvals @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );

  let root: string | undefined;
  let session: NativeDesktopSession | undefined;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;

  test.afterEach(async () => {
    await cleanUp(
      () => session?.close(),
      () => core?.stop(),
      () => (root ? rmSync(root, { recursive: true, force: true }) : undefined),
    );
    session = undefined;
    core = undefined;
    root = undefined;
  });

  test("Approve at the terminal of the agent runs what the agent asked for, and Decline does not", async () => {
    test.setTimeout(150_000);
    const sigoBin = sigoBinary();
    test.skip(!sigoBin || !hc, "Requires compiled sigo daemon and SIGO_TEST_HC.");

    const directory = mkdtempSync("/tmp/sigo-n1216-");
    root = directory;
    chmodSync(directory, 0o700);
    const coreRoot = join(directory, "core");
    const running = await startCore(coreRoot, "inbox-approvals");
    core = running;
    session = await launchNativeDesktop(directory, {
      coreSocket: running.socketPath,
      env: { SIGO_HOST_DAEMON_BIN: sigoBin, SIGO_MANAGE_HOST_DAEMON: "1" },
    });
    const { client } = session;
    await expect
      .poll(async () => (await client.layoutSnapshot()).connected, { timeout: 25_000 })
      .toBe(true);

    const stateDirectory = join(directory, "state");
    const env = {
      PATH: process.env.PATH,
      HOME: directory,
      HC_SOCKET: running.socketPath,
      SIGO_STATE_DIR: stateDirectory,
    };
    const policy = () => {
      const listing = runSigoCapture(env, ["device", "list", "--json"]);
      expect(listing.code, listing.output).toBe(0);
      return z.object({ policy: z.string() }).parse(JSON.parse(listing.stdout)).policy;
    };
    const callCore = (...args: string[]) =>
      execFileSync(hc!, args, {
        cwd: directory,
        env: { ...env, HOME: coreRoot },
        encoding: "utf8",
        timeout: 15_000,
      });
    const sidebar = async () => sidebarSchema.parse(await client.call("inbox.sidebar"));

    /** Lets an agent ask for a new-device policy, and returns the ID of its Request. */
    const ask = async (name: string, change: "on" | "off") => {
      const receipt = join(directory, `${name}.json`);
      const { address } = hcRunReceiptSchema.parse(
        JSON.parse(
          callCore(
            "run",
            "--bg",
            "--no-parent",
            "--no-notify",
            "--name",
            name,
            "python3",
            "-u",
            "-c",
            AGENT,
            receipt,
            "/usr/bin/env",
            `SIGO_STATE_DIR=${stateDirectory}`,
            compiledSigo(),
            "device",
            "approval",
            change,
            "--yes",
            "--json",
          ),
        ),
      );
      await expect
        .poll(() => JSON.parse(callCore("get", address, "--json")).reported, { timeout: 15_000 })
        .toBe(true);
      callCore("keys", address, "enter");
      await expect.poll(() => existsSync(receipt), { timeout: 25_000 }).toBe(true);
      const result = receiptSchema.parse(JSON.parse(readFileSync(receipt, "utf8")));
      expect(result.code, result.stderr + result.stdout).toBe(6);
      return requestSchema.parse(JSON.parse(result.stdout)).error.requestId;
    };
    const stateOf = async (id: string) =>
      (await sidebar()).approvals.find((approval) => approval.id === id)?.state;

    const outside = runSigoCapture(env, ["device", "approval", "on", "--yes", "--json"]);
    expect(outside.code, outside.output).toBe(0);
    expect(policy()).toBe("approve");
    /** Opens the agent from its row in `Needs you`. It is in no Space, so it opens in a Peek. */
    const openAsker = async (id: string) => {
      const asked = (await sidebar()).approvals.find((approval) => approval.id === id);
      if (!asked) throw new Error(`no request ${id}`);
      const { environmentId, coreId, terminalId } = asked;
      await expectViewVisible(client, "sidebar-fold-group:needs");
      await clickView(
        client,
        `sidebar-row-agent:terminal:${environmentId}:${coreId}:${terminalId}`,
      );
      await expect
        .poll(async () => (await client.layoutSnapshot()).peek, { timeout: 15_000 })
        .toMatchObject({ open: true, terminalId });
    };

    const approved = await ask("approve-me", "off");
    await expect.poll(async () => (await sidebar()).needsYouCount, { timeout: 25_000 }).toBe(1);
    expect((await sidebar()).approvals).toEqual([
      expect.objectContaining({
        id: approved,
        state: "pending",
        agent: "claude-code",
        action: "Allow new devices automatically",
      }),
    ]);
    // Nothing happens before the click.
    expect(policy()).toBe("approve");
    await openAsker(approved);
    expect(policy()).toBe("approve");
    await clickView(client, "pane-approval-approve-peek");
    await expect.poll(() => stateOf(approved), { timeout: 25_000 }).toBe("approved");
    expect(policy()).toBe("trust");
    expect((await sidebar()).needsYouCount).toBe(0);

    // Only `off` asks a person: `on` makes the computer stricter. So it is on again first.
    expect(runSigoCapture(env, ["device", "approval", "on", "--yes", "--json"]).code).toBe(0);
    expect(policy()).toBe("approve");
    const declined = await ask("decline-me", "off");
    await expect.poll(async () => (await sidebar()).needsYouCount, { timeout: 25_000 }).toBe(1);
    await openAsker(declined);
    await clickView(client, "pane-approval-decline-peek");
    await expect.poll(() => stateOf(declined), { timeout: 25_000 }).toBe("declined");
    expect(policy()).toBe("approve");
    expect((await sidebar()).needsYouCount).toBe(0);
  });
});
