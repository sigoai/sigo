import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import {
  OPERATION_APPROVAL_PATH,
  operationApprovalSchema,
  terminalInboxSchema,
} from "../../contexts/terminals/src/contract.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import {
  compiledSigo,
  runHostDaemon,
  runSigoCapture,
  rustDaemonSocketPath,
} from "./host-daemon-fixture.ts";
import { localOwnerFetch, signInLocalOwner } from "./local-environment.ts";

const probe = String.raw`
import json, subprocess, sys, time
mode, output, body, *command = sys.argv[1:]
if mode == 'agent':
    print('\x1b]7501;state=working:app=claude-code\x1b\\', end='', flush=True)
line = sys.stdin.readline()
if line:
    child = subprocess.run(command, input=body, capture_output=True, text=True)
    with open(output, 'w') as f:
        json.dump(dict(code=child.returncode, stdout=child.stdout, stderr=child.stderr), f)
time.sleep(20)
`;

const receiptSchema = z.object({ code: z.number(), stdout: z.string(), stderr: z.string() });
const cliApproval = z.object({
  error: z.object({ code: z.literal("approval_required"), requestId: z.uuid() }),
});
const nativeApproval = z.object({ kind: z.literal("approval_required"), requestId: z.uuid() });
const terminalSchema = z.object({ address: z.string(), reported: z.boolean().optional() });

test("real native callers require one human decision only in Agent context", async ({ page }) => {
  const hc = process.env.SIGO_TEST_HC;
  test.skip(!hc, "Requires an isolated herdr-core.");
  test.setTimeout(75_000);
  const root = mkdtempSync("/tmp/sigo-approval-");
  const home = join(root, "computer");
  const stateDirectory = join(home, "state");
  mkdirSync(home, { mode: 0o700 });
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  try {
    core = await startCore(join(root, "core"), "approval-origin");
    const env = {
      PATH: process.env.PATH,
      HOME: home,
      HC_SOCKET: core.socketPath,
      SIGO_STATE_DIR: stateDirectory,
      SIGO_PORT: "0",
    };
    daemon = runHostDaemon(env, 15_000);
    const origin = await daemon.origin;
    const owner = await localOwnerFetch(stateDirectory, origin);
    const observer = await localOwnerFetch(stateDirectory, origin);
    const approvalInbox = async () =>
      terminalInboxSchema.parse(await (await owner("/api/inbox")).json()).approvals ?? [];
    const policy = () => {
      const listing = runSigoCapture(env, ["device", "list", "--json"]);
      expect(listing.code, listing.output).toBe(0);
      return z.object({ policy: z.string() }).parse(JSON.parse(listing.stdout)).policy;
    };

    const outside = runSigoCapture(env, ["device", "approval", "off", "--yes", "--json"]);
    expect(outside.code, outside.output).toBe(0);
    expect(policy()).toBe("trust");

    function callCore(...args: string[]) {
      if (!hc || !core) throw new Error("Isolated core is unavailable.");
      return execFileSync(hc, args, {
        cwd: root,
        env: { ...env, HOME: join(root, "core") },
        encoding: "utf8",
        timeout: 10_000,
      });
    }
    async function invokePane(mode: "shell" | "agent", input: string, command: string[]) {
      const receipt = join(root, `receipt-${mode}-${command.length}.json`);
      const { address } = terminalSchema.parse(
        JSON.parse(
          callCore(
            "run",
            "--bg",
            "--no-parent",
            "--no-notify",
            "python3",
            "-u",
            "-c",
            probe,
            mode,
            receipt,
            input,
            "/usr/bin/env",
            `SIGO_STATE_DIR=${stateDirectory}`,
            ...command,
          ),
        ),
      );
      if (mode === "agent")
        await expect
          .poll(() => terminalSchema.parse(JSON.parse(callCore("get", address, "--json"))).reported)
          .toBe(true);
      callCore("keys", address, "enter");
      let result: z.infer<typeof receiptSchema> | undefined;
      await expect
        .poll(() => {
          try {
            result = receiptSchema.parse(JSON.parse(readFileSync(receipt, "utf8")));
            return true;
          } catch {
            return false;
          }
        })
        .toBe(true);
      if (!result) throw new Error("The receipt was not written.");
      return result;
    }

    const inPane = (mode: "shell" | "agent", ...command: string[]) => invokePane(mode, "", command);
    const command = [compiledSigo(), "device", "approval", "on", "--yes", "--json"];
    const ordinaryPane = await inPane("shell", ...command);
    expect(ordinaryPane.code, ordinaryPane.stderr + ordinaryPane.stdout).toBe(0);
    expect(policy()).toBe("approve");

    const pending = await inPane("agent", ...command.with(3, "off"));
    expect(pending.code, pending.stderr + pending.stdout).toBe(6);
    const { requestId } = cliApproval.parse(JSON.parse(pending.stdout)).error;
    expect(policy()).toBe("approve");
    expect(await approvalInbox()).toContainEqual(
      expect.objectContaining({
        id: requestId,
        agent: "claude-code",
        state: "pending",
        action: "Allow new devices automatically",
      }),
    );

    const unauthenticated = await fetch(new URL(OPERATION_APPROVAL_PATH, origin), {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ requestId, decision: "approve" }),
    });
    expect(unauthenticated.status).toBe(403);
    await signInLocalOwner(page.context(), stateDirectory, origin);
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto(origin);
    const card = page.getByRole("region", { name: "Operation approval" });
    await expect(card.getByText("Allow new devices automatically")).toBeVisible();
    await expect(card.getByText("claude-code")).toBeVisible();
    await recordDesignShot(card, {
      board: "RequestCard",
      state: { platform: "desk", requestMode: "approval", settled: "false" },
      theme: "light",
    });
    await card.getByRole("button", { name: "Approve" }).click();
    await expect(card.getByText("Approved on This computer")).toBeVisible();
    await recordDesignShot(card, {
      board: "RequestCard",
      state: { platform: "desk", requestMode: "approval", settled: "true" },
      theme: "light",
    });
    expect(policy()).toBe("trust");
    const repeated = await observer(OPERATION_APPROVAL_PATH, { requestId, decision: "decline" });
    expect(operationApprovalSchema.parse(await repeated.json()).state).toBe("approved");

    expect(runSigoCapture(env, ["device", "approval", "on", "--json"]).code).toBe(0);
    const useRustSocket = existsSync(rustDaemonSocketPath(stateDirectory));
    const direct = join(root, useRustSocket ? "direct.ts" : "direct.mjs");
    if (useRustSocket) {
      const localClient = new URL("./proto-backend/local-client.ts", import.meta.url);
      const protocol = new URL("../../packages/daemon-protocol/src/index.ts", import.meta.url);
      writeFileSync(
        direct,
        `
        import { connectProtoLocalDaemon } from ${JSON.stringify(localClient.href)};
        import { isDaemonRpcError, OwnerAccessService } from ${JSON.stringify(protocol.href)};
        const client = await connectProtoLocalDaemon(${JSON.stringify(stateDirectory)});
        try {
          await client.rpc.unary(
            OwnerAccessService.method.setOwnerPolicy,
            { policy: "trust" },
            { signal: AbortSignal.timeout(8_000) },
          );
          console.log(JSON.stringify({ kind: "applied" }));
        } catch (error) {
          if (isDaemonRpcError(error) && error.domainCode === "approval_required") {
            console.log(JSON.stringify({ kind: "approval_required", requestId: error.details.request_id }));
          } else {
            throw error;
          }
        } finally {
          client.close();
        }
      `,
      );
    } else {
      const client = new URL("../../apps/host-daemon/dist/protocol-client.js", import.meta.url);
      writeFileSync(
        direct,
        `
        import { requestNativeOwnerDevice } from ${JSON.stringify(client.href)};
        const reply = await requestNativeOwnerDevice(${JSON.stringify(stateDirectory)},
          { protocolVersion: [1], appVersion: "0.0.0", features: [] },
          { action: "policy", policy: "trust" }, AbortSignal.timeout(8_000));
        console.log(JSON.stringify(reply));
      `,
      );
    }
    const bypass = await inPane("agent", process.execPath, direct);
    expect(bypass.code, bypass.stderr).toBe(0);
    expect(JSON.parse(bypass.stdout), bypass.stdout).toMatchObject({ kind: "approval_required" });
    const directId = nativeApproval.parse(JSON.parse(bypass.stdout)).requestId;
    expect(policy()).toBe("approve");
    const declined = await observer(OPERATION_APPROVAL_PATH, {
      requestId: directId,
      decision: "decline",
    });
    expect(operationApprovalSchema.parse(await declined.json()).state).toBe("declined");
    expect(policy()).toBe("approve");

    const raw = await invokePane("agent", '{"action":"policy","policy":"trust"}', [
      compiledSigo(),
      "api",
      "ownerDevice",
      "--yes",
      "--json",
    ]);
    expect(raw.code, raw.stderr + raw.stdout).toBe(6);
    const rawId = cliApproval.parse(JSON.parse(raw.stdout)).error.requestId;
    expect(policy()).toBe("approve");
    expect(await approvalInbox()).toContainEqual(
      expect.objectContaining({
        id: rawId,
        agent: "claude-code",
        state: "pending",
        action: "Allow new devices automatically",
      }),
    );
    const approved = await observer(OPERATION_APPROVAL_PATH, {
      requestId: rawId,
      decision: "approve",
    });
    expect(operationApprovalSchema.parse(await approved.json()).state).toBe("approved");
    expect(policy()).toBe("trust");
  } finally {
    await cleanUp(
      () => daemon?.stop(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("unattributable native caller fails closed with caller_identity_unavailable and applies zero writes", async () => {
  const hc = process.env.SIGO_TEST_HC;
  test.skip(!hc, "Requires an isolated herdr-core.");
  test.setTimeout(45_000);
  const root = mkdtempSync("/tmp/sigo-fail-closed-");
  const home = join(root, "computer");
  const stateDirectory = join(home, "state");
  mkdirSync(home, { mode: 0o700 });
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  try {
    core = await startCore(join(root, "core"), "fail-closed-origin");
    const env = {
      PATH: process.env.PATH,
      HOME: home,
      HC_SOCKET: core.socketPath,
      SIGO_STATE_DIR: stateDirectory,
      SIGO_PORT: "0",
    };
    daemon = runHostDaemon(env, 15_000);
    await daemon.origin;

    const policy = () => {
      const listing = runSigoCapture(env, ["device", "list", "--json"]);
      expect(listing.code, listing.output).toBe(0);
      return z.object({ policy: z.string() }).parse(JSON.parse(listing.stdout)).policy;
    };

    expect(runSigoCapture(env, ["device", "approval", "on", "--json"]).code).toBe(0);
    expect(policy()).toBe("approve");

    // Stop the local core so the Host daemon cannot attribute any native caller's lineage.
    await core.stop();
    core = undefined;

    const failedCli = runSigoCapture(env, ["device", "approval", "off", "--yes", "--json"]);
    expect(failedCli.code, failedCli.output).not.toBe(0);
    expect(JSON.parse(failedCli.stdout)).toMatchObject({
      error: {
        code: "failed",
        message: "The Computer service could not verify the calling process.",
      },
    });
    expect(policy()).toBe("approve");

    const useRustSocket = existsSync(rustDaemonSocketPath(stateDirectory));
    const direct = join(root, useRustSocket ? "direct-fail-closed.ts" : "direct-fail-closed.mjs");
    if (useRustSocket) {
      const localClient = new URL("./proto-backend/local-client.ts", import.meta.url);
      const protocol = new URL("../../packages/daemon-protocol/src/index.ts", import.meta.url);
      writeFileSync(
        direct,
        `
        import { connectProtoLocalDaemon } from ${JSON.stringify(localClient.href)};
        import { isDaemonRpcError, OwnerAccessService } from ${JSON.stringify(protocol.href)};
        const client = await connectProtoLocalDaemon(${JSON.stringify(stateDirectory)});
        try {
          await client.rpc.unary(
            OwnerAccessService.method.setOwnerPolicy,
            { policy: "trust" },
            { signal: AbortSignal.timeout(8_000) },
          );
          console.log(JSON.stringify({ kind: "applied" }));
        } catch (error) {
          if (isDaemonRpcError(error)) {
            console.log(JSON.stringify({ kind: "error", code: error.domainCode }));
          } else {
            throw error;
          }
        } finally {
          client.close();
        }
      `,
      );
    } else {
      const client = new URL("../../apps/host-daemon/dist/protocol-client.js", import.meta.url);
      writeFileSync(
        direct,
        `
        import { requestNativeOwnerDevice } from ${JSON.stringify(client.href)};
        const reply = await requestNativeOwnerDevice(${JSON.stringify(stateDirectory)},
          { protocolVersion: [1], appVersion: "0.0.0", features: [] },
          { action: "policy", policy: "trust" }, AbortSignal.timeout(8_000));
        console.log(JSON.stringify(reply));
      `,
      );
    }
    const directOut = execFileSync(process.execPath, [direct], {
      env,
      encoding: "utf8",
      timeout: 15_000,
    });
    expect(JSON.parse(directOut)).toMatchObject({
      kind: "error",
      code: "caller_identity_unavailable",
    });
    expect(policy()).toBe("approve");
  } finally {
    await cleanUp(
      () => daemon?.stop(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
