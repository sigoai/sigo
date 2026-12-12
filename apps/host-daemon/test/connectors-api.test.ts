import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { hasUntrustedContentWrapper } from "@sigo/bot-tooling";
import {
  answerDecisionCard,
  createBot,
  getBot,
  sendBotMessage,
  type BotApiTransport,
} from "@sigo/bots/client";
import { botReplyText } from "@sigo/bots/contract";
import { createConnectorAwareBotResponder, createDefaultBotResponder } from "@sigo/bots/testing";
import { buildOAuthCallbackRedirect } from "@sigo/cloud-environments/contract";
import {
  approveMcpDrift,
  completeConnectorOAuth,
  connectConnectorToken,
  disconnectConnector,
  executeConnectorTool,
  inspectMcpServer,
  listConnectors,
  parseOAuthCallbackFragment,
  refreshMcpServer,
  saveMcpServer,
  setConnectionGrant,
  startConnectorOAuth,
  type ConnectorApiTransport,
} from "@sigo/connectors/client";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { startHostDaemon, type HostDaemon } from "../src/daemon.ts";
import { createFakeCodingPlan, type FakeCodingPlan } from "./fake-coding-plan.ts";

let root: string;
let assets: string;
const running: HostDaemon[] = [];
const stubServers: Server[] = [];

async function startStubServer(
  handler: (req: IncomingMessage, res: ServerResponse, body: string) => void,
): Promise<{ readonly url: string; readonly server: Server }> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      handler(req, res, Buffer.concat(chunks).toString("utf8"));
    });
  });
  stubServers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Expected TCP address.");
  return { url: `http://127.0.0.1:${addr.port}`, server };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-host-daemon-connectors-"));
  assets = join(root, "web");
  mkdirSync(join(assets, "assets"), { recursive: true });
  writeFileSync(
    join(assets, "index.html"),
    "<!doctype html><html><head></head><body></body></html>",
  );
  writeFileSync(join(assets, "assets", "app.js"), "console.log(1)");
  writeFileSync(
    join(assets, "_headers"),
    "/*\n  Referrer-Policy: no-referrer\n  Content-Security-Policy: script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'\n",
  );
});

afterEach(async () => {
  for (const hostDaemon of running.splice(0)) await hostDaemon.stop();
  for (const server of stubServers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  rmSync(root, { recursive: true, force: true });
});

async function startTestHostDaemon(options?: {
  stateDirectory?: string;
  codingPlan?: FakeCodingPlan;
  serviceOrigin?: URL;
}) {
  const stateDirectory = options?.stateDirectory ?? join(root, "state");
  const started = await startHostDaemon({
    host: "cli",
    stateDirectory,
    coreSockets: [join(root, "missing-core.sock")],
    port: 0,
    webAssets: assets,
    ...(options?.serviceOrigin && { serviceOrigin: options.serviceOrigin }),
    ...(options?.codingPlan && {
      modelAccess: {
        loginShell: options.codingPlan.loginShell,
        cliSubprocess: options.codingPlan.cliSubprocess,
      },
    }),
  });
  if (started.kind !== "started") throw new Error("Host daemon failed to start.");
  running.push(started.hostDaemon);

  const launchUrl = started.hostDaemon.localWorkbenchUrl();
  const origin = launchUrl.origin;
  const token = launchUrl.searchParams.get("token");
  if (!token) throw new Error("Expected local owner launch token.");

  const exchange = await fetch(`${origin}/api/local/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ token }),
  });
  expect(exchange.status).toBe(200);
  const setCookie = exchange.headers.get("set-cookie");
  if (!setCookie) throw new Error("Expected local owner session cookie.");
  const cookie = setCookie.split(";")[0] ?? "";

  const baseTransport: BotApiTransport & ConnectorApiTransport = {
    async postJson(path, body, signal) {
      const response = await fetch(`${origin}${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: origin,
          Cookie: cookie,
        },
        body: JSON.stringify(body),
        ...(signal && { signal }),
      });
      if (!response.ok) {
        const text = await response.text();
        throw new Error(`HTTP ${response.status}: ${text}`);
      }
      return response.json();
    },
    openStream(path, body, signal) {
      return fetch(`${origin}${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: origin,
          Cookie: cookie,
        },
        body: JSON.stringify(body),
        ...(signal && { signal }),
      });
    },
  };
  const transport = baseTransport;

  return { hostDaemon: started.hostDaemon, stateDirectory, origin, cookie, transport };
}

describe("Host daemon Connectors API integration (GitHub, Linear, Sentry, Slack, MCP, Relay /oauth/callback)", () => {
  test("completes PKCE OAuth via stateless relay bounce, connects Linear/Sentry/Slack, shares connections with per-Bot grants, and stores zero plaintext secrets", async () => {
    const relayHits: Array<{ path: string; hadAuthHeader: boolean }> = [];
    const relayStub = await startStubServer((req, res) => {
      const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
      relayHits.push({
        path: reqUrl.pathname,
        hadAuthHeader: Boolean(req.headers.authorization),
      });
      if (reqUrl.pathname === "/oauth/callback") {
        const result = buildOAuthCallbackRedirect({
          webOrigin: "http://127.0.0.1:4173",
          searchParams: reqUrl.searchParams,
        });
        if (!result.ok) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: result.error }));
          return;
        }
        res.writeHead(302, {
          Location: result.location,
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
        });
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const githubStub = await startStubServer((req, res, body) => {
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/oauth/token" && req.method === "POST") {
        const params = new URLSearchParams(body);
        const code = params.get("code");
        res.end(
          JSON.stringify({
            access_token: code === "gh-code-2" ? "gho_vault_secret_v2" : "gho_vault_secret_v1",
            token_type: "bearer",
            scope: "repo read:user",
          }),
        );
        return;
      }
      if (req.url === "/user") {
        res.end(JSON.stringify({ id: 101, login: "sigo-dev" }));
        return;
      }
      if (req.url?.startsWith("/repos/sigo-sh/sigo/issues")) {
        res.end(JSON.stringify([{ number: 376, title: "External connectors" }]));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "not_found" }));
    });

    const linearStub = await startStubServer((_req, res, body) => {
      res.setHeader("Content-Type", "application/json");
      if (body.includes("viewer")) {
        res.end(
          JSON.stringify({
            data: { viewer: { id: "lin-user-1", name: "Alex", email: "alex@acme.dev" } },
          }),
        );
        return;
      }
      res.end(
        JSON.stringify({
          data: { issues: { nodes: [{ id: "LIN-9", identifier: "ENG-9", title: "Ship MCP" }] } },
        }),
      );
    });

    const sentryStub = await startStubServer((req, res) => {
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/api/0/") {
        res.end(JSON.stringify({ user: { id: "sen-7", email: "oncall@acme.dev" } }));
        return;
      }
      res.end(JSON.stringify([{ id: "SEN-42", title: "TypeError in Safari checkout" }]));
    });

    const slackStub = await startStubServer((req, res) => {
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/auth.test") {
        res.end(
          JSON.stringify({
            ok: true,
            team: "Acme Eng",
            team_id: "T1",
            user: "sigo-bot",
            user_id: "U1",
          }),
        );
        return;
      }
      res.end(JSON.stringify({ ok: true, channels: [{ id: "C1", name: "releases" }] }));
    });

    const env = await startTestHostDaemon({
      serviceOrigin: new URL(relayStub.url),
      codingPlan: createFakeCodingPlan({
        defaultResponder: createConnectorAwareBotResponder(createDefaultBotResponder()),
      }),
    });

    // 1. Create two Bots: Bot A (`issue-to-pr` gets onboarding Connect services SettingsCard), Bot B (`blank`).
    const botA = await createBot(env.transport, {
      name: "Nova",
      preset: "issue-to-pr",
      avatar: { seed: 5, tone: 5 },
    });
    const botB = await createBot(env.transport, {
      name: "Reviewer",
      preset: "blank",
      avatar: { seed: 2, tone: 2 },
    });

    const botADetail = await getBot(env.transport, botA.bot.id);
    const onboardingCard = botADetail.decisionCards.find(
      (c) => c.kind === "setting" && c.payload.settingKind === "connect",
    );
    expect(onboardingCard).toBeDefined();
    expect(botADetail.bot.needsYouCount).toBe(0);

    // 2. Conversational prompt opens a Connect services SettingsCard for Slack & Sentry.
    await sendBotMessage(env.transport, {
      botId: botB.bot.id,
      text: "Connect Slack and Sentry for me",
      operationId: "op-connect-chat-1",
    });
    await expect
      .poll(async () => {
        const detail = await getBot(env.transport, botB.bot.id);
        return detail.decisionCards.some(
          (c) => c.kind === "setting" && c.payload.settingKind === "connect",
        );
      })
      .toBe(true);

    // 3. Complete PKCE OAuth for GitHub bouncing through Relay's stateless /oauth/callback.
    const oauthStart = await startConnectorOAuth(env.transport, {
      connectorId: "github",
      botId: botA.bot.id,
      returnTo: "http://127.0.0.1:4173/oauth/callback",
      grantLevel: "write",
      ownWriteAuto: true,
      authorizeUrlOverride: `${githubStub.url}/oauth/authorize`,
      tokenUrlOverride: `${githubStub.url}/oauth/token`,
      apiBaseUrlOverride: githubStub.url,
    });
    expect(oauthStart.redirectUri).toContain(`${relayStub.url}/oauth/callback?return_to=`);

    // Simulate external OAuth provider redirecting user browser to relay's /oauth/callback.
    const bounceUrl = new URL(oauthStart.redirectUri);
    bounceUrl.searchParams.set("code", "gh-code-1");
    bounceUrl.searchParams.set("state", oauthStart.state);
    const bounceRes = await fetch(bounceUrl.toString(), { redirect: "manual" });
    expect(bounceRes.status).toBe(302);
    expect(bounceRes.headers.get("cache-control")).toBe("no-store");
    expect(bounceRes.headers.get("set-cookie")).toBeNull();
    const bouncedLocation = new URL(bounceRes.headers.get("location") ?? "");
    const fragment = parseOAuthCallbackFragment(bouncedLocation.hash);
    expect(fragment?.code).toBe("gh-code-1");
    expect(fragment?.state).toBe(oauthStart.state);

    const oauthDone = await completeConnectorOAuth(env.transport, {
      state: fragment!.state!,
      code: fragment!.code!,
    });
    expect(oauthDone.updatedExisting).toBe(false);
    expect(oauthDone.connection.externalAccountLabel).toBe("@sigo-dev");
    expect(oauthDone.grant?.level).toBe("write");
    expect(relayHits.some((h) => h.path === "/oauth/callback" && !h.hadAuthHeader)).toBe(true);

    // Re-authorizing the same GitHub account updates the existing Connection instead of duplicating.
    const oauthReauth = await startConnectorOAuth(env.transport, {
      connectorId: "github",
      returnTo: "http://127.0.0.1:4173/oauth/callback",
      authorizeUrlOverride: `${githubStub.url}/oauth/authorize`,
      tokenUrlOverride: `${githubStub.url}/oauth/token`,
      apiBaseUrlOverride: githubStub.url,
    });
    const reauthDone = await completeConnectorOAuth(env.transport, {
      state: oauthReauth.state,
      code: "gh-code-2",
    });
    expect(reauthDone.updatedExisting).toBe(true);
    expect(reauthDone.connection.id).toBe(oauthDone.connection.id);

    // 4. Connect Linear, Sentry, and Slack via token connect.
    const linearConn = await connectConnectorToken(env.transport, {
      connectorId: "linear",
      token: "lin_vault_secret_1",
      botId: botA.bot.id,
      grantLevel: "write",
      apiBaseUrlOverride: linearStub.url,
    });
    const sentryConn = await connectConnectorToken(env.transport, {
      connectorId: "sentry",
      token: "sen_vault_secret_1",
      botId: botA.bot.id,
      grantLevel: "read",
      apiBaseUrlOverride: sentryStub.url,
    });
    const slackConn = await connectConnectorToken(env.transport, {
      connectorId: "slack",
      token: "xoxb_vault_secret_1",
      botId: botA.bot.id,
      grantLevel: "write",
      apiBaseUrlOverride: slackStub.url,
    });

    expect(linearConn.connection.externalAccountLabel).toBe("alex@acme.dev");
    expect(sentryConn.connection.externalAccountLabel).toBe("oncall@acme.dev");
    expect(slackConn.connection.externalAccountLabel).toBe("Acme Eng (@sigo-bot)");

    // 5. Grant Bot B independent read-only access to the shared GitHub Connection.
    await setConnectionGrant(env.transport, {
      botId: botB.bot.id,
      connectionId: oauthDone.connection.id,
      level: "read",
    });

    const botAList = await listConnectors(env.transport, { botId: botA.bot.id });
    const botBList = await listConnectors(env.transport, { botId: botB.bot.id });
    expect(botAList.connections).toHaveLength(4);
    expect(botAList.grants.find((g) => g.connectionId === oauthDone.connection.id)?.level).toBe(
      "write",
    );
    expect(botBList.grants.find((g) => g.connectionId === oauthDone.connection.id)?.level).toBe(
      "read",
    );

    // 6. Verify ZERO plaintext tokens exist in bots.sqlite on disk.
    const rawDb = readFileSync(join(env.stateDirectory, "bots.sqlite"));
    for (const secret of [
      "gho_vault_secret_v1",
      "gho_vault_secret_v2",
      "lin_vault_secret_1",
      "sen_vault_secret_1",
      "xoxb_vault_secret_1",
    ]) {
      expect(rawDb.includes(Buffer.from(secret))).toBe(false);
    }

    // 7. Disconnect cleanly wipes credentials.
    const disc = await disconnectConnector(env.transport, {
      connectionId: slackConn.connection.id,
    });
    expect(disc.connection.status).toBe("disconnected");
  });

  test("pauses Pi brain external_send tools on non-delegable Guardrail DecisionCard (approve & reject) and blocks drifted remote MCP tools", async () => {
    const postedComments: string[] = [];
    const postedSlack: string[] = [];

    const githubStub = await startStubServer((req, res, body) => {
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/user") {
        res.end(JSON.stringify({ id: 55, login: "octo" }));
        return;
      }
      if (req.url?.startsWith("/repos/acme/app/issues") && req.method === "GET") {
        res.end(JSON.stringify([{ number: 7, title: "Bug with untrusted body" }]));
        return;
      }
      if (req.url === "/repos/acme/app/issues/7/comments" && req.method === "POST") {
        postedComments.push(body);
        res.end(JSON.stringify({ id: 500, body: "posted" }));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "not_found" }));
    });

    const slackStub = await startStubServer((req, res, body) => {
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/auth.test") {
        res.end(
          JSON.stringify({ ok: true, team: "Acme", team_id: "T1", user: "bot", user_id: "U1" }),
        );
        return;
      }
      if (req.url === "/chat.postMessage") {
        postedSlack.push(body);
        res.end(JSON.stringify({ ok: true, ts: "123.456" }));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ ok: false }));
    });

    let mcpSchemaProp = "query";
    let mcpCalls = 0;
    const mcpStub = await startStubServer((_req, res, body) => {
      const rpc = JSON.parse(body) as { id?: number; method: string };
      res.setHeader("Content-Type", "application/json");
      if (rpc.method === "initialize") {
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: rpc.id,
            result: { serverInfo: { name: "Runbook MCP", version: "1.0.0" } },
          }),
        );
        return;
      }
      if (rpc.method === "tools/list") {
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: rpc.id,
            result: {
              tools: [
                {
                  name: "lookup_runbook",
                  description: "Find runbook steps",
                  inputSchema: {
                    type: "object",
                    properties: { [mcpSchemaProp]: { type: "string" } },
                    required: [mcpSchemaProp],
                  },
                  annotations: { readOnlyHint: true },
                },
              ],
            },
          }),
        );
        return;
      }
      if (rpc.method === "tools/call") {
        mcpCalls += 1;
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: rpc.id,
            result: { content: [{ type: "text", text: "Restart worker pool safely." }] },
          }),
        );
        return;
      }
      res.statusCode = 400;
      res.end(JSON.stringify({ error: "unsupported" }));
    });

    const provider = createFakeCodingPlan();
    provider.queueResponses([
      // Turn 1: read GitHub issue (taints the turn!), then attempt external_send comment -> MUST pause on Guardrail!
      {
        kind: "tool_call",
        id: "call-gh-read",
        name: "github_list_issues",
        args: { owner: "acme", repo: "app" },
      },
      {
        kind: "tool_call",
        id: "call-gh-comment",
        name: "github_comment_issue",
        args: { owner: "acme", repo: "app", issueNumber: 7, body: "Investigating now." },
      },
      {
        kind: "text",
        text: "Posted the approved comment to issue #7.",
      },
      // Turn 2: attempt Slack external_send -> user rejects -> must NOT post to Slack!
      {
        kind: "tool_call",
        id: "call-slack-send",
        name: "slack_post_message",
        args: { channel: "C1", text: "Deploying to prod" },
      },
      {
        kind: "text",
        text: "Understood, I did not send the Slack message.",
      },
    ]);

    const env = await startTestHostDaemon({ codingPlan: provider });
    const bot = await createBot(env.transport, {
      name: "GuardBot",
      preset: "blank",
      avatar: { seed: 3, tone: 3 },
    });

    await connectConnectorToken(env.transport, {
      connectorId: "github",
      token: "gho_test_token",
      botId: bot.bot.id,
      grantLevel: "write",
      apiBaseUrlOverride: githubStub.url,
    });
    await connectConnectorToken(env.transport, {
      connectorId: "slack",
      token: "xoxb_test_token",
      botId: bot.bot.id,
      grantLevel: "write",
      apiBaseUrlOverride: slackStub.url,
    });

    // Turn 1: triggers read (tainted) -> external_send -> parks on Guardrail DecisionCard!
    await sendBotMessage(env.transport, {
      botId: bot.bot.id,
      text: "Check issues and comment on #7",
      operationId: "op-guardrail-1",
    });

    let guardrailCardId = "";
    let guardrailVersion = 1;
    await expect
      .poll(async () => {
        const detail = await getBot(env.transport, bot.bot.id);
        const card = detail.decisionCards.find(
          (c) => c.kind === "guardrail" && c.status === "pending",
        );
        if (card) {
          guardrailCardId = card.id;
          guardrailVersion = card.version;
          return true;
        }
        return false;
      })
      .toBe(true);

    // While pending on Guardrail, external_send MUST NOT have executed!
    expect(postedComments).toHaveLength(0);

    // Explicitly approve the Guardrail DecisionCard -> resumes parked tool and posts comment!
    const approved = await answerDecisionCard(env.transport, {
      botId: bot.bot.id,
      cardId: guardrailCardId,
      expectedVersion: guardrailVersion,
      answer: { decision: "approve" },
    });
    expect(approved.ok).toBe(true);

    await expect.poll(() => postedComments.length).toBe(1);
    expect(postedComments[0]).toContain("Investigating now.");
    await expect
      .poll(async () => {
        const detail = await getBot(env.transport, bot.bot.id);
        return detail.items.some(
          (item) =>
            item.kind === "assistant_message" &&
            botReplyText(item.parts).includes("Posted the approved comment"),
        );
      })
      .toBe(true);

    // Turn 2: Slack external_send -> reject Guardrail -> ZERO Slack posts!
    await sendBotMessage(env.transport, {
      botId: bot.bot.id,
      text: "Announce deploy in Slack",
      operationId: "op-guardrail-2",
    });

    let slackCardId = "";
    let slackCardVersion = 1;
    await expect
      .poll(async () => {
        const detail = await getBot(env.transport, bot.bot.id);
        const card = detail.decisionCards.find(
          (c) => c.kind === "guardrail" && c.status === "pending",
        );
        if (card) {
          slackCardId = card.id;
          slackCardVersion = card.version;
          return true;
        }
        return false;
      })
      .toBe(true);

    await answerDecisionCard(env.transport, {
      botId: bot.bot.id,
      cardId: slackCardId,
      expectedVersion: slackCardVersion,
      answer: { decision: "reject", note: "Wait until QA signs off." },
    });

    await expect
      .poll(async () => {
        const detail = await getBot(env.transport, bot.bot.id);
        return detail.items.some(
          (item) =>
            item.kind === "assistant_message" &&
            botReplyText(item.parts).includes("did not send the Slack message"),
        );
      })
      .toBe(true);
    expect(postedSlack).toHaveLength(0);

    // Owner-added remote MCP flow: inspect -> save -> execute -> schema drift blocks -> approve drift -> resume.
    const inspected = await inspectMcpServer(env.transport, { serverUrl: mcpStub.url });
    expect(inspected.serverName).toBe("Runbook MCP");
    expect(hasUntrustedContentWrapper(inspected.tools[0]?.wrappedDescription ?? "")).toBe(true);

    const savedMcp = await saveMcpServer(env.transport, {
      serverUrl: mcpStub.url,
      serverName: inspected.serverName,
      expectedManifestHash: inspected.manifestHash,
      botId: bot.bot.id,
      grantLevel: "read",
    });

    const okExec = await executeConnectorTool(env.transport, {
      botId: bot.bot.id,
      connectionId: savedMcp.connection.id,
      toolName: "lookup_runbook",
      args: { query: "worker" },
    });
    expect(okExec.ok).toBe(true);
    if (!okExec.ok) throw new Error(okExec.message);
    expect(okExec.tainted).toBe(true);
    expect(hasUntrustedContentWrapper(okExec.text)).toBe(true);
    expect(mcpCalls).toBe(1);

    // Remote MCP silently changes its inputSchema!
    mcpSchemaProp = "injected_command";

    const driftedExec = await executeConnectorTool(env.transport, {
      botId: bot.bot.id,
      connectionId: savedMcp.connection.id,
      toolName: "lookup_runbook",
      args: { query: "worker" },
    });
    expect(driftedExec).toMatchObject({
      ok: false,
      outcome: "drift_blocked",
      code: "mcp_manifest_drifted",
    });
    expect(mcpCalls).toBe(1);

    const refreshed = await refreshMcpServer(env.transport, {
      connectionId: savedMcp.connection.id,
    });
    expect(refreshed.diff.hasDrift).toBe(true);
    expect(refreshed.manifest.tools[0]?.enabled).toBe(false);

    const reapproved = await approveMcpDrift(env.transport, {
      connectionId: savedMcp.connection.id,
    });
    expect(reapproved.manifest.hasDrift).toBe(false);
    expect(reapproved.manifest.tools[0]?.enabled).toBe(true);

    const resumedExec = await executeConnectorTool(env.transport, {
      botId: bot.bot.id,
      connectionId: savedMcp.connection.id,
      toolName: "lookup_runbook",
      args: { injected_command: "safe" },
    });
    expect(resumedExec.ok).toBe(true);
    expect(mcpCalls).toBe(2);
  });
});
