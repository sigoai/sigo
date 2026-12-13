import { mkdirSync, mkdtempSync, rmSync, writeFileSync, copyFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { issueLocalOwnerToken, readLocalCredential } from "../../contexts/access/src/server.ts";
import { terminalDirectorySchema } from "../../contexts/terminals/src/contract.ts";
import {
  FAKE_CLAUDE,
  FAKE_CLAUDE_SESSION_ID,
  openRelayConversationsChannel,
} from "./conversations-channel.ts";
import { startCore } from "./core-fixture.ts";
import { createDevice, proveDevice } from "./environment-client.ts";
import { runDevices, runDevicesAsync } from "./host-daemon-fixture.ts";
import { startLinkedEnvironment } from "./linked-environment.ts";

// Chat channel over the Relay stream tunnel (ADR-0012, SIGO-490): a Trusted device with the observe purpose gets the
// same entries as the local owner, anything else is refused, and revoking the device ends an open channel.

const FIXTURE = new URL(
  "../../contexts/conversations/test/fixtures/claude-real-shape.jsonl",
  import.meta.url,
);

test("Chat channel over Relay: trusted observe device reads entries, others are refused, revocation ends it", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated real hc");
  const root = mkdtempSync("/tmp/sc-rl-");
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "bin", "fake-claude.py"), FAKE_CLAUDE);
  copyFileSync(FIXTURE, join(root, "fixture.jsonl"));
  const core = await startCore(join(root, "c"), "chat-relay");
  // A single command, so core's foreground.pid is the program itself (ADR-0012).
  if (!core.runChild) throw new Error("Requires a real core.");
  core.runChild(null, "claude", [
    "python3",
    "-u",
    join(root, "bin", "fake-claude.py"),
    root,
    join(root, "fixture.jsonl"),
    FAKE_CLAUDE_SESSION_ID,
  ]);
  const linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });
  try {
    const trusted = await createDevice();
    const session = await linked.trust(trusted, { name: "Test Phone", kind: "phone" });

    // No session, or a proof for another purpose, is refused (Relay maps the refused local upgrade to 502).
    expect((await openRelayConversationsChannel(linked.target, null, null, {})).status).toBe(502);
    const wrongProof = await proveDevice(linked.target, trusted, "directory", session);
    expect(
      (await openRelayConversationsChannel(linked.target, null, session, wrongProof)).status,
    ).toBe(502);

    const origin = await linked.hostDaemon.origin;
    const credential = readLocalCredential(join(root, "state"));
    if (!credential) throw new Error("Missing local credential.");
    const redeemed = await fetch(new URL("/api/local/session", origin), {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ token: issueLocalOwnerToken(credential) }),
    });
    const cookie = redeemed.headers.getSetCookie()[0]?.split(";")[0];
    if (!cookie) throw new Error("Missing local owner cookie.");
    const directory = terminalDirectorySchema.parse(
      await (
        await fetch(new URL("/api/terminals", origin), {
          method: "POST",
          headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json" },
          body: "{}",
        })
      ).json(),
    );
    const found = directory.cores.flatMap((entry) =>
      entry.terminals
        .filter((terminal) => terminal.name === "claude")
        .map((terminal) => ({
          environmentId: directory.environmentId,
          coreId: entry.coreId,
          address: terminal.address,
        })),
    )[0];
    if (!found) throw new Error("claude terminal not found.");

    const opened = await openRelayConversationsChannel(linked.target, trusted, session);
    expect(opened.status).toBe(200);
    const channel = opened.channel!;
    // The fake reports its status and PID file shortly after launch; retry until Chat can map it.
    await expect
      .poll(
        async () => {
          const before = channel.frames.length;
          channel.send({ id: before + 1, op: "open", reference: found });
          await new Promise((resolve) => setTimeout(resolve, 500));
          const tail = channel.frames.at(-1);
          return tail?.op;
        },
        { timeout: 20_000 },
      )
      .toBe("opened");
    const last = channel.frames.at(-1)!;
    if (last.op !== "opened") throw new Error("unreachable");
    expect(last.conversationId).toBe(FAKE_CLAUDE_SESSION_ID);
    // Counted independently from the fixture: messages, thinking, and every tool call with its result. The fixture's
    // first typed message follows the same record as its second, so Claude Code went back and dropped it (0119 §8).
    const count = (kind: string) => last.entries.filter((entry) => entry.kind === kind).length;
    expect(last.entries).toHaveLength(81);
    expect(["user", "assistant", "thinking", "tool_call", "tool_result"].map(count)).toEqual([
      1, 4, 20, 28, 28,
    ]);

    // Revoking the device ends the open channel immediately.
    const listed = runDevices(linked.env);
    expect(listed.code, listed.output).toBe(0);
    const deviceId = [...listed.output.matchAll(/^\s*([0-9a-f]{12})\s/gm)][0]?.[1];
    if (!deviceId) throw new Error(`No device id in: ${listed.output}`);
    const revoked = await runDevicesAsync(linked.env, "revoke", deviceId);
    expect(revoked.code, revoked.output).toBe(0);
    await Promise.race([
      channel.ended,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("channel did not end")), 15_000),
      ),
    ]);
    expect(channel.frames.at(-1)).toEqual({ id: 0, op: "end", reason: "access_revoked" });
    channel.close();
  } finally {
    await linked.dispose();
    await core.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
