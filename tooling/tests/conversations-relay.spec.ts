import { mkdirSync, mkdtempSync, rmSync, writeFileSync, copyFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { issueLocalOwnerToken, readLocalCredential } from "../../contexts/access/src/server.ts";
import {
  CONVERSATIONS_CHANNEL_PATH,
  decodeConversationsResponse,
  type ConversationsResponse,
} from "../../contexts/conversations/src/contract.ts";
import { readChannelStream } from "../../contexts/relay/src/channel-client.ts";
import { terminalDirectorySchema } from "../../contexts/terminals/src/contract.ts";
import { FAKE_CLAUDE, FAKE_CLAUDE_SESSION_ID } from "./conversations-channel.ts";
import { startCore } from "./core-fixture.ts";
import { createDevice } from "./environment-client.ts";
import { runDevices, runDevicesAsync } from "./host-daemon-fixture.ts";
import { startLinkedEnvironment } from "./linked-environment.ts";
import { fixtureSecureChannel } from "./remote-computer-fixture.ts";

// A trusted Secure channel can open Chat. Untrusted or revoked device keys cannot dispatch Chat traffic.

const FIXTURE = new URL(
  "../../contexts/conversations/test/fixtures/claude-real-shape.jsonl",
  import.meta.url,
);

test("Chat over the Secure channel checks device trust and closes on revocation", async ({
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
  const environmentId = linked.target.environmentId;
  const trusted = await createDevice();
  const manager = await fixtureSecureChannel(
    linked.site.service,
    linked.owner,
    environmentId,
    trusted,
    true,
  );
  try {
    const unknown = await fixtureSecureChannel(
      linked.site.service,
      linked.owner,
      environmentId,
      await createDevice(),
    );
    try {
      await expect(
        unknown.openStream(environmentId, CONVERSATIONS_CHANNEL_PATH, { priority: "metadata" }),
      ).rejects.toThrow("The Environment has not approved this device.");
    } finally {
      unknown.dispose();
    }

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

    const stream = await manager.openStream(environmentId, CONVERSATIONS_CHANNEL_PATH, {
      priority: "metadata",
    });
    const opened = await readChannelStream(stream);
    expect(opened.head.status).toBe(200);
    const frames: ConversationsResponse[] = [];
    const receiving = (async () => {
      for await (const chunk of opened.body) {
        const frame = decodeConversationsResponse(chunk);
        if (!frame) throw new Error("Invalid Chat channel response.");
        frames.push(frame);
      }
    })();
    void receiving.catch(() => {});
    // The fake reports its status and PID file shortly after launch; retry until Chat can map it.
    await expect
      .poll(
        async () => {
          const before = frames.length;
          await stream.send(
            new TextEncoder().encode(
              JSON.stringify({ id: before + 1, op: "open", reference: found }),
            ),
          );
          await new Promise((resolve) => setTimeout(resolve, 500));
          const tail = frames.at(-1);
          return tail?.op;
        },
        { timeout: 20_000 },
      )
      .toBe("opened");
    const last = frames.at(-1)!;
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
      stream.finished,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("channel did not end")), 15_000),
      ),
    ]);
    await expect(
      manager.openStream(environmentId, CONVERSATIONS_CHANNEL_PATH, { priority: "metadata" }),
    ).rejects.toThrow("The Environment revoked this device.");
  } finally {
    manager.dispose();
    await linked.dispose();
    await core.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
