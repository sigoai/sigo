import { joinEnvironment } from "@sigo/access/client";
import { describe, expect, it } from "vitest";

import { decideApproval, subscribeInbox } from "../environment-api.ts";
import { openTerminalChannel } from "../terminal-channel.ts";
import type { DeviceSigner, RecordsTunnel } from "./connection.ts";
import { sessionConnection, type SessionTransport } from "./session-connection.ts";

// On cold start, the Inbox stream, terminal directory, and terminal data channel each discover the missing AccessSession and join (observed in SIGO-294).
// Environment challenges bind to the issuing session: proofs must be presented on the same session that issued the challenge, even if another request rotates the session in between.

let tokens = 0;
function token() {
  tokens += 1;
  return String(tokens).padStart(43, "a");
}

/** Yield a few macrotasks to simulate Relay round-trip latency and interleave concurrent requests. */
async function hop(times = 1) {
  for (let index = 0; index < times; index += 1)
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

/** Environment stub: issues and consumes challenges per Host daemon's rules; each `/api/connect` creates a new session (older sessions remain valid). */
function fakeEnvironment(
  connectDelays: number[] = [],
  /** Called after issuing the challenge and before sending the reply. */
  afterChallenge?: (purpose: string) => Promise<void>,
) {
  const sessions = new Set<string>();
  const challenges = new Map<string, { purpose: string; session: string | null }>();
  const rejected: string[] = [];
  let connects = 0;
  let opened = 0;

  function reply(status: number, body: object | "", session?: string | null) {
    return {
      status,
      session,
      body: (async function* () {
        if (body !== "") yield new TextEncoder().encode(JSON.stringify(body));
      })(),
      close() {},
    };
  }

  function consume(body: object, purpose: string, session: string | null) {
    const challenge = "challenge" in body && typeof body.challenge === "string" && body.challenge;
    const issued = challenge && challenges.get(challenge);
    if (challenge) challenges.delete(challenge);
    return issued && issued.purpose === purpose && issued.session === session;
  }

  const purposes: Record<string, string> = {
    "/api/approvals/approve": "approve",
    "/api/approvals/deny": "deny",
    "/api/inbox/stream": "inbox",
  };

  const transport: SessionTransport = {
    async request(path, body, session, _signal, beforeSend) {
      await hop();
      beforeSend?.();
      if (path === "/api/challenge") {
        const purpose = (body as { purpose: string }).purpose;
        if (purpose !== "connect" && !(session && sessions.has(session)))
          return reply(401, { error: "session_required" });
        const challenge = token();
        challenges.set(challenge, { purpose, session: purpose === "connect" ? null : session });
        await afterChallenge?.(purpose);
        return reply(200, { challenge });
      }
      if (path === "/api/connect") {
        await hop(connectDelays[connects++] ?? 1);
        if (!consume(body, "connect", null)) return reply(401, { error: "invalid_proof" });
        const created = token();
        sessions.add(created);
        return reply(200, {}, created);
      }
      const purpose = purposes[path];
      if (!purpose) return reply(404, {});
      if (!(session && sessions.has(session)) || !consume(body, purpose, session)) {
        rejected.push(path);
        return reply(401, { error: "invalid_proof" });
      }
      // Approve and deny do not read the response body; the Inbox stream stub ends immediately without emitting events.
      return reply(200, "");
    },
    async openRecords(proof, session) {
      await hop();
      const accepted =
        session !== null && sessions.has(session) && consume(JSON.parse(proof), "observe", session);
      if (!accepted) rejected.push("records");
      else opened += 1;
      return {
        head: { status: accepted ? 200 : 502 },
        body: (async function* () {})(),
        send: async () => undefined,
        close() {},
      } satisfies RecordsTunnel;
    },
  };
  return { transport, rejected, connects: () => connects, opened: () => opened };
}

const device: DeviceSigner = {
  key: { kty: "EC", crv: "P-256", x: "x", y: "y" },
  sign: async () => new Uint8Array(64),
};

function connect(transport: SessionTransport) {
  return sessionConnection({
    id: "env",
    transport,
    device: async () => device,
    join: (post, signal) =>
      joinEnvironment(post, device, signal, {
        sha256: () => new Uint8Array(32),
        issueGrant: async () => {
          throw new Error("已受信设备不需要 grant");
        },
        refusesGrant: () => false,
      }),
  });
}

describe("冷启动并发接入", () => {
  it("多个带证明的请求与数据通道同时发现没有会话：只接入一次，全部成功", async () => {
    const environment = fakeEnvironment([1, 1, 1, 1]);
    const connection = connect(environment.transport);
    const signal = new AbortController().signal;
    // The stub tunnel closes immediately after opening (no hello); this test only checks whether the handshake is accepted.
    const channel = openTerminalChannel(
      connection,
      { environmentId: "env", coreId: "core", address: "t1" },
      true,
      signal,
    ).catch(() => undefined);
    const results = await Promise.allSettled([
      decideApproval(connection, "d1", "approve", signal),
      decideApproval(connection, "d2", "deny", signal),
      (async () => {
        for await (const inbox of subscribeInbox(connection, signal)) return inbox;
        return undefined;
      })(),
    ]);
    expect(results.map(({ status }) => status)).toEqual(["fulfilled", "fulfilled", "fulfilled"]);
    await channel;
    expect(environment.rejected).toEqual([]);
    expect(environment.opened()).toBe(1);
    expect(environment.connects()).toBe(1);
  });

  it("取挑战后别处换了会话：证明仍随签发它的会话出示", async () => {
    let rejoin: (() => Promise<void>) | undefined;
    const environment = fakeEnvironment([], async (purpose) => {
      // After the approve request obtains its challenge and before it presents its proof, another flow (e.g. "Reconnect") re-joins and rotates the session.
      if (purpose === "approve") await rejoin?.();
    });
    const connection = connect(environment.transport);
    const signal = new AbortController().signal;
    await connection.join(signal);
    rejoin = () => connection.join(signal);
    await decideApproval(connection, "d1", "approve", signal);
    expect(environment.connects()).toBe(2);
    expect(environment.rejected).toEqual([]);
  });

  it("合并的接入里一个发起方中止，不影响其他等待者", async () => {
    const environment = fakeEnvironment([3]);
    const connection = connect(environment.transport);
    const leaving = new AbortController();
    const left = connection.join(leaving.signal);
    const stayed = connection.join(new AbortController().signal);
    leaving.abort();
    await expect(left).rejects.toBeDefined();
    await stayed;
    await decideApproval(connection, "d1", "approve", new AbortController().signal);
    expect(environment.connects()).toBe(1);
    expect(environment.rejected).toEqual([]);
  });
});
