import {
  getProofDiff,
  isModelNotReady,
  listBots,
  openLivePreview,
  sendBotMessage,
  wakeLivePreview,
} from "@sigo/bots/client";
import { createDefaultBotGuardrails } from "@sigo/bots/contract";
import { botActions, createBotOnEnvironment } from "@sigo/bots/headless";
import {
  BotSnapshotsService,
  BotsService,
  DaemonRpcError,
  DOMAIN_CODES,
  LivePreviewService,
  StatusCode,
} from "@sigo/daemon-protocol";
import { serveTestRpc } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import { fakeEnvironmentConnection } from "../test/environment-connection.ts";

const { relayForMock, saveSnapshotKeyMock } = vi.hoisted(() => ({
  relayForMock: vi.fn(),
  saveSnapshotKeyMock: vi.fn(async () => undefined),
}));

vi.mock("../environment/relay.ts", () => ({
  relayConnectionFor: relayForMock,
}));

vi.mock("../security/access-scopes.ts", () => ({
  loadMobileSnapshotKey: vi.fn(async () => undefined),
  saveMobileSnapshotKey: saveSnapshotKeyMock,
  mobileAccess: { lease: vi.fn() },
}));

vi.mock("../account/account-client.ts", () => ({
  readBearer: vi.fn(async () => undefined),
}));

vi.mock("@expo/dom-webview", () => ({ DomWebView: "DomWebView" }));
vi.mock("react-native", () => ({
  Modal: "Modal",
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  StyleSheet: { create: (styles: object) => styles, hairlineWidth: 1 },
  Text: "Text",
  View: "View",
}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
vi.mock("../platform/theme/useThemeColors.ts", () => ({ useThemeColors: () => ({}) }));
vi.mock("../ui/index.ts", () => ({
  Button: "Button",
  Callout: "Callout",
  Icon: "Icon",
  LoadingPanel: "LoadingPanel",
}));

import { syncMobileSnapshotKey } from "./cloud-snapshots.ts";
import { buildLivePreviewRedeemUrl } from "./live-preview-sheet.tsx";
import { mobileBotTarget } from "./mobile-bot-target.ts";

const service = new URL("https://sigo.example");
const environmentId = "env-mobile-bots";
const now = 1_790_000_000_000;

function makeProtoSummary(id = "bot_123456abcdef", name = "Atlas") {
  return {
    id,
    environmentId,
    name,
    preset: "blank",
    avatar: { seed: 3, tone: 1 },
    responsibility: "Build and verify changes",
    runtime: "local",
    agentDriver: "claude-code",
    status: "active",
    createdAt: now,
    updatedAt: now,
    lastActivityAt: now,
    lastMessagePreview: `I am ${name}.`,
    lastMessageSeq: 1,
    readSeq: 1,
    unread: false,
    needsYouCount: 0,
    inProgressCount: 0,
    hasPausedAt: false,
    pausedAt: 0,
    soulUpdatedAt: now,
    soulUpdatedBy: "user",
    memoryUpdatedAt: now,
    memoryUpdatedBy: "user",
    memoryNoteCount: 0,
    autonomyLevel: "routine_questions",
    guardrails: createDefaultBotGuardrails().map((rule) => ({
      id: rule.id,
      label: rule.label,
      description: rule.description,
      enabled: rule.enabled,
      nonDelegable: rule.nonDelegable,
      hasMaxDurationMs: rule.maxDurationMs !== undefined,
      maxDurationMs: rule.maxDurationMs ?? 0,
      pattern: rule.pattern ?? "",
    })),
  };
}

describe("Mobile BotsService & Live Preview Protobuf contract", () => {
  const cleanups: (() => void)[] = [];

  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
    vi.clearAllMocks();
  });

  it("wires mobileBotTarget to shared BotsService RPCs (catalog, create, send, diff, snapshot key)", async () => {
    const summary = makeProtoSummary();
    const sentMessages: Array<{ botId: string; text: string; operationId: string }> = [];
    const createdNames: string[] = [];
    const rpc = await serveTestRpc((server) => {
      server.handleUnary(BotsService.method.listBots, () => ({
        environmentId,
        revision: 4,
        bots: [summary],
      }));
      server.handleUnary(BotsService.method.createBot, (req) => {
        createdNames.push(req.name);
        return {
          bot: makeProtoSummary("bot_created00001", req.name),
          items: [],
          documents: [],
        };
      });
      server.handleUnary(BotsService.method.sendBotMessage, (req) => {
        sentMessages.push({ botId: req.botId, text: req.text, operationId: req.operationId });
        return {
          bot: summary,
          turnId: "turn-1",
          userItem: {
            kind: "user_message",
            id: "item-u1",
            botId: req.botId,
            seq: 2,
            turnId: "turn-1",
            code: "",
            text: req.text,
            parts: [],
            createdAt: now,
            payloadJson: JSON.stringify({
              kind: "user_message",
              id: "item-u1",
              botId: req.botId,
              seq: 2,
              turnId: "turn-1",
              text: req.text,
              createdAt: now,
            }),
          },
          steered: false,
        };
      });
      server.handleUnary(BotsService.method.getProofDiff, (req) => ({
        proofId: req.proofId,
        taskNumber: 7,
        title: "Fix mobile layout",
        additions: 14,
        deletions: 2,
        totalFiles: 1,
        filesJson: [
          JSON.stringify({
            path: req.filePath || "apps/mobile/src/files-channel.ts",
            status: "modified",
            add: 14,
            del: 2,
            diff: "@@ -1,2 +1,4 @@\n+export const ok = true;",
          }),
        ],
      }));
      server.handleUnary(BotSnapshotsService.method.getSnapshotKey, () => ({
        keyBase64Url: "A".repeat(43),
      }));
    });
    cleanups.push(() => rpc.dispose());

    const controller = new AbortController();
    const lease = {
      scope: { origin: service.origin, environmentId },
      signal: controller.signal,
    } as NonNullable<ReturnType<typeof fakeEnvironmentConnection>["access"]>;
    const connection = fakeEnvironmentConnection({ rpc, access: lease });
    relayForMock.mockReturnValue(connection);

    const target = mobileBotTarget(service, environmentId);
    expect(target.rpc).toBe(rpc);

    const catalog = await listBots(target.rpc);
    expect(catalog.environmentId).toBe(environmentId);
    expect(catalog.bots).toMatchObject([{ id: summary.id, name: "Atlas" }]);

    const queryClient = createTestQueryClient();
    const created = await createBotOnEnvironment(queryClient, target, {
      name: "Iris",
      preset: "blank",
      avatar: { seed: 2, tone: 1 },
      responsibility: "Review PRs",
    });
    expect(created.bot).toMatchObject({ id: "bot_created00001", name: "Iris" });
    expect(createdNames).toEqual(["Iris"]);

    const sent = await sendBotMessage(target.rpc, {
      botId: summary.id,
      text: "Run checks",
      operationId: "op-1",
    });
    expect(sent.turnId).toBe("turn-1");
    expect(sentMessages).toEqual([{ botId: summary.id, text: "Run checks", operationId: "op-1" }]);

    const actions = botActions(queryClient, target, summary.id);
    const diff = await actions.diff({
      proofId: "proof-1",
      filePath: "apps/mobile/src/files-channel.ts",
    });
    expect(diff).toMatchObject({ proofId: "proof-1", taskNumber: 7, additions: 14, deletions: 2 });

    const directDiff = await getProofDiff(target.rpc, {
      botId: summary.id,
      proofId: "proof-1",
    });
    expect(directDiff.files).toHaveLength(1);

    const key = await syncMobileSnapshotKey(lease, target.rpc);
    expect(key).toBe("A".repeat(43));
    expect(saveSnapshotKeyMock).toHaveBeenCalledWith(lease, "A".repeat(43));
  });

  it("opens and wakes Live Preview over BotsService and builds the authenticated Relay redeem URL", async () => {
    const calls: string[] = [];
    const rpc = await serveTestRpc((server) => {
      server.handleUnary(LivePreviewService.method.openLivePreview, (req) => {
        calls.push(`open:${req.botId}:${req.proofId}:${String(req.wake)}`);
        return {
          ok: false,
          reason: "asleep",
          note: "Preview server is asleep",
        };
      });
      server.handleUnary(LivePreviewService.method.wakeLivePreview, (req) => {
        calls.push(`wake:${req.botId}:${req.proofId}`);
        return {
          ok: true,
          proofId: req.proofId,
          title: "Live preview · mobile",
          state: "ready",
          grantToken: "grant_mobile_1234567890",
          redeemPath: "/preview/redeem",
          previewOrigin: "http://127.0.0.1:4321",
          expiresAt: now + 60_000,
        };
      });
    });
    cleanups.push(() => rpc.dispose());

    const connection = fakeEnvironmentConnection({ rpc });
    relayForMock.mockReturnValue(connection);
    const target = mobileBotTarget(service, environmentId);
    const actions = botActions(createTestQueryClient(), target, "bot-1");

    const asleep = await actions.preview({ proofId: "proof-9" });
    expect(asleep).toEqual({
      ok: false,
      reason: "asleep",
      note: "Preview server is asleep",
    });

    const directAsleep = await openLivePreview(target.rpc, { botId: "bot-1", proofId: "proof-9" });
    expect(directAsleep.ok).toBe(false);

    const woken = await wakeLivePreview(target.rpc, "bot-1", "proof-9");
    expect(woken).toMatchObject({
      ok: true,
      proofId: "proof-9",
      grantToken: "grant_mobile_1234567890",
    });
    if (!woken.ok) throw new Error("Expected woken preview grant.");

    const redeemUrl = buildLivePreviewRedeemUrl(
      new URL("https://relay.sigo.example"),
      woken,
      environmentId,
    );
    expect(redeemUrl).toBe(
      `https://relay.sigo.example/v1/environments/${environmentId}/preview/redeem?grant=grant_mobile_1234567890`,
    );
    expect(calls).toEqual([
      "open:bot-1:proof-9:false",
      "open:bot-1:proof-9:false",
      "wake:bot-1:proof-9",
    ]);
  });

  it("surfaces model_not_ready domain failures from BotsService.sendBotMessage", async () => {
    const rpc = await serveTestRpc((server) => {
      server.handleUnary(BotsService.method.sendBotMessage, () => {
        throw new DaemonRpcError(
          StatusCode.FAILED_PRECONDITION,
          DOMAIN_CODES.MODEL_NOT_READY,
          "Connect a model provider first.",
          {
            model_readiness: JSON.stringify({
              state: "not_found",
              source: "coding_plan",
              codingPlan: "claude_code",
              label: "Claude Code",
            }),
          },
        );
      });
    });
    cleanups.push(() => rpc.dispose());

    const connection = fakeEnvironmentConnection({ rpc });
    relayForMock.mockReturnValue(connection);
    const target = mobileBotTarget(service, environmentId);

    const error = await sendBotMessage(target.rpc, {
      botId: "bot-1",
      text: "Hello",
      operationId: "op-fail",
    }).catch((caught: unknown) => caught);
    expect(isModelNotReady(error)).toBe(true);
  });
});
