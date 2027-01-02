import { describe, expect, test, vi } from "vitest";

import {
  AccountTokenStatus,
  computeAccountTokenRefreshDelayMs,
  createDesktopBridgeClient,
  decodeWebToNative,
  DensityPreference,
  DesktopBridgeActionError,
  DesktopUpdatePhase,
  encodeNativeToWeb,
  RightPanelState,
  SensitiveActionErrorCode,
  ThemePreference,
  type DesktopBridgeFocusEvent,
  type DesktopBridgeFocusStateEvent,
  type DesktopBridgeNavigateEvent,
  type DesktopBridgePaletteSearchRequestEvent,
  type DesktopBridgePreferences,
  type DesktopBridgeShortcutsSyncEvent,
  type DesktopBridgeTransport,
  type DesktopBridgeUpdate,
  type NativeToWebInit,
  type WebToNative,
} from "./index.ts";

function createTestTransport(serviceOrigin = "https://api.sigo.sh") {
  const sent: WebToNative[] = [];
  const listeners = new Set<(bytes: Uint8Array) => void>();
  const transport: DesktopBridgeTransport = {
    host: "desktop",
    serviceOrigin,
    send(bytes) {
      sent.push(decodeWebToNative(bytes));
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  const deliver = (message: NativeToWebInit) => {
    const bytes = encodeNativeToWeb(message);
    for (const listener of listeners) listener(bytes);
  };
  return { transport, sent, deliver };
}

describe("computeAccountTokenRefreshDelayMs", () => {
  test("refreshes 15-minute tokens two minutes before expiry", () => {
    const now = 1_000_000;
    const fifteenMin = 15 * 60 * 1_000;
    expect(computeAccountTokenRefreshDelayMs(now + fifteenMin, now)).toBe(13 * 60 * 1_000);
  });

  test("refreshes short-TTL tokens at 60% of remaining TTL without spinning", () => {
    const now = 1_000_000;
    expect(computeAccountTokenRefreshDelayMs(now + 5_000, now)).toBe(3_000);
    expect(computeAccountTokenRefreshDelayMs(now + 20, now)).toBe(50);
    expect(computeAccountTokenRefreshDelayMs(now - 10, now)).toBe(0);
  });
});

describe("createDesktopBridgeClient", () => {
  function token(requestId: string, value: string): NativeToWebInit {
    return {
      requestId,
      payload: {
        case: "accountToken",
        value: {
          status: AccountTokenStatus.AUTHENTICATED,
          serviceOrigin: "https://api.sigo.sh",
          token: value,
          expiresAtMs: BigInt(Date.now() + 600_000),
          accountId: "acct-1",
        },
      },
    };
  }

  test("never returns a cached or in-flight token for another Service", async () => {
    const { transport, sent, deliver } = createTestTransport();
    const client = createDesktopBridgeClient(transport);
    try {
      const first = client.getAccountToken();
      const other = client.getAccountToken({ serviceOrigin: "https://other.test" });
      deliver(token(sent[0]?.requestId ?? "", "jwt"));
      await expect(first).resolves.toBe("jwt");
      expect(sent).toHaveLength(2);
      deliver(token(sent[1]?.requestId ?? "", "wrong-service"));
      await expect(other).rejects.toMatchObject({ code: "origin_mismatch" });
      const cached = client.getAccountToken({ serviceOrigin: "https://other.test" });
      expect(sent).toHaveLength(3);
      deliver(token(sent[2]?.requestId ?? "", "wrong-service"));
      await expect(cached).rejects.toMatchObject({ code: "origin_mismatch" });
    } finally {
      client.dispose();
    }
  });

  test("a reply after timeout cannot authenticate the page", async () => {
    vi.useFakeTimers();
    const { transport, sent, deliver } = createTestTransport();
    const client = createDesktopBridgeClient(transport, { requestTimeoutMs: 100 });
    try {
      await Promise.all([
        expect(client.getAccountToken()).rejects.toMatchObject({ code: "timeout" }),
        vi.advanceTimersByTimeAsync(100),
      ]);
      deliver(token(sent[0]?.requestId ?? "", "late"));
      expect(client.getSnapshot().hasToken).toBe(false);
    } finally {
      client.dispose();
      vi.useRealTimers();
    }
  });

  test("a response from before sign-out cannot restore the token", async () => {
    const { transport, sent, deliver } = createTestTransport();
    const client = createDesktopBridgeClient(transport);
    try {
      const reading = client.getAccountToken();
      client.requestSignOut();
      deliver(token(sent[0]?.requestId ?? "", "old"));
      await expect(reading).resolves.toBeUndefined();
      expect(client.getSnapshot()).toMatchObject({ status: "signed_out", hasToken: false });
    } finally {
      client.dispose();
    }
  });

  test("a slower token request cannot replace a forced refresh or a native push", async () => {
    const { transport, sent, deliver } = createTestTransport();
    const client = createDesktopBridgeClient(transport);
    try {
      const reading = client.getAccountToken();
      const refresh = client.getAccountToken({ forceRefresh: true });
      deliver(token(sent[1]?.requestId ?? "", "new"));
      await expect(refresh).resolves.toBe("new");
      deliver(token(sent[0]?.requestId ?? "", "old"));
      await expect(reading).resolves.toBe("new");
      const next = client.getAccountToken({ forceRefresh: true });
      deliver(token("", "pushed"));
      deliver(token(sent[2]?.requestId ?? "", "older"));
      await expect(next).resolves.toBe("pushed");
      await expect(client.getAccountToken()).resolves.toBe("pushed");
    } finally {
      client.dispose();
    }
  });
  test("requests, caches in memory, deduplicates concurrent reads, and proactively refreshes JWT before expiry", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-18T12:00:00.000Z"));
      const { transport, sent, deliver } = createTestTransport();
      const client = createDesktopBridgeClient(transport);

      const p1 = client.getAccountToken();
      const p2 = client.getAccountToken();
      expect(sent).toHaveLength(1);
      expect(sent[0]?.payload.case).toBe("requestAccountToken");
      const firstReqId = sent[0]?.requestId ?? "";

      deliver({
        requestId: firstReqId,
        payload: {
          case: "accountToken",
          value: {
            status: AccountTokenStatus.AUTHENTICATED,
            serviceOrigin: "https://api.sigo.sh",
            token: "jwt-v1",
            expiresAtMs: BigInt(Date.now() + 10_000),
            accountId: "acct-1",
          },
        },
      });

      await expect(p1).resolves.toBe("jwt-v1");
      await expect(p2).resolves.toBe("jwt-v1");
      expect(client.getSnapshot()).toMatchObject({
        status: "authenticated",
        accountId: "acct-1",
        hasToken: true,
      });

      // Cached read returns without sending another bridge message.
      await expect(client.getAccountToken()).resolves.toBe("jwt-v1");
      expect(sent).toHaveLength(1);

      // Advance to proactive refresh point (60% of 10s = 6s).
      await vi.advanceTimersByTimeAsync(6_000);
      expect(sent).toHaveLength(2);
      expect(sent[1]?.payload).toEqual({
        case: "requestAccountToken",
        value: expect.objectContaining({ forceRefresh: true }),
      });

      deliver({
        requestId: sent[1]?.requestId ?? "",
        payload: {
          case: "accountToken",
          value: {
            status: AccountTokenStatus.AUTHENTICATED,
            serviceOrigin: "https://api.sigo.sh",
            token: "jwt-v2",
            expiresAtMs: BigInt(Date.now() + 900_000),
            accountId: "acct-1",
          },
        },
      });

      // Next read receives the seamlessly refreshed token without interrupting callers.
      await expect(client.getAccountToken()).resolves.toBe("jwt-v2");
      client.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  test("clears in-memory token on native SessionCleared push and requestSignOut", async () => {
    const { transport, sent, deliver } = createTestTransport();
    const client = createDesktopBridgeClient(transport);

    deliver({
      requestId: "",
      payload: {
        case: "accountToken",
        value: {
          status: AccountTokenStatus.AUTHENTICATED,
          serviceOrigin: "https://api.sigo.sh",
          token: "jwt-live",
          expiresAtMs: BigInt(Date.now() + 600_000),
          accountId: "acct-1",
        },
      },
    });
    expect(client.getSnapshot().status).toBe("authenticated");
    await expect(client.getAccountToken()).resolves.toBe("jwt-live");

    deliver({
      requestId: "",
      payload: {
        case: "sessionCleared",
        value: {
          serviceOrigin: "https://api.sigo.sh",
          reason: "signed_out",
        },
      },
    });
    expect(client.getSnapshot()).toMatchObject({
      status: "signed_out",
      hasToken: false,
      accountId: undefined,
    });

    client.requestSignOut("https://api.sigo.sh");
    expect(sent.at(-1)?.payload.case).toBe("requestSignOut");
    client.dispose();
  });

  test("dispatches PAT creation intent over bridge and maps created result and typed errors", async () => {
    const { transport, sent, deliver } = createTestTransport();
    const client = createDesktopBridgeClient(transport);

    const createdPromise = client.createPersonalAccessToken({
      name: "Release bot",
      expiresInDays: 30,
    });
    expect(sent).toHaveLength(1);
    const req = sent[0];
    expect(req?.payload).toMatchObject({
      case: "sensitiveAccountAction",
      value: {
        action: {
          case: "createPersonalAccessToken",
          value: {
            name: "Release bot",
            expiresInDays: 30,
          },
        },
      },
    });

    deliver({
      requestId: req?.requestId ?? "",
      payload: {
        case: "sensitiveAccountAction",
        value: {
          outcome: {
            case: "createdPersonalAccessToken",
            value: {
              id: "pat-42",
              name: "Release bot",
              displayPrefix: "sigo_pat_1234",
              expiresAtMs: 1_800_000_000_000n,
              createdAtMs: 1_797_408_000_000n,
              token: "sigo_pat_123456789012345678901234567890abcdef",
            },
          },
        },
      },
    });

    await expect(createdPromise).resolves.toEqual({
      id: "pat-42",
      name: "Release bot",
      displayPrefix: "sigo_pat_1234",
      expiresAt: 1_800_000_000_000,
      createdAt: 1_797_408_000_000,
      token: "sigo_pat_123456789012345678901234567890abcdef",
    });

    const cancelledPromise = client.createPersonalAccessToken({
      name: "Denied",
      expiresInDays: null,
    });
    const req2 = sent[1];
    deliver({
      requestId: req2?.requestId ?? "",
      payload: {
        case: "sensitiveAccountAction",
        value: {
          outcome: {
            case: "error",
            value: {
              code: SensitiveActionErrorCode.CANCELLED,
              message: "Cancelled by user.",
              httpStatus: 0,
            },
          },
        },
      },
    });

    await expect(cancelledPromise).rejects.toThrow(DesktopBridgeActionError);
    await expect(cancelledPromise).rejects.toMatchObject({
      code: SensitiveActionErrorCode.CANCELLED,
    });
    client.dispose();
  });

  test("sends navigation and sync intents and delivers incoming native push events", () => {
    const { transport, sent, deliver } = createTestTransport();
    const client = createDesktopBridgeClient(transport);

    const navigated: DesktopBridgeNavigateEvent[] = [];
    const closed: string[] = [];
    const syncedPrefs: DesktopBridgePreferences[] = [];
    const syncedShortcuts: DesktopBridgeShortcutsSyncEvent[] = [];
    const focused: DesktopBridgeFocusEvent[] = [];
    const focusStates: DesktopBridgeFocusStateEvent[] = [];

    client.onNavigate((e) => navigated.push(e));
    client.onCloseTab((id) => closed.push(id));
    client.onSyncPreferences((p) => syncedPrefs.push(p));
    const toggled: string[] = [];
    client.onToggleRightPanel((tabId) => toggled.push(tabId));
    client.onSyncShortcuts((s) => syncedShortcuts.push(s));
    client.onFocusSurface((f) => focused.push(f));
    client.onFocusState((s) => focusStates.push(s));

    const preview = {
      environmentId: "env-1",
      botId: "bot-1",
      attemptId: "attempt-1",
      title: "Pay page",
      wake: false,
    };
    client.openLivePreview(preview);
    expect(sent.at(-1)?.payload).toEqual({
      case: "openLivePreview",
      value: expect.objectContaining(preview),
    });
    client.openTerminalPane({
      environmentId: "env-1",
      terminalId: "t-1",
      coreId: "c-1",
      peek: true,
    });
    client.reportWebRoute({ tabId: "tab-1", route: "/payments/tasks", title: "WS", peek: false });
    client.reportRightPanel({ tabId: "tab-1", state: "bot-home-closed" });
    expect(sent.at(-1)?.payload).toMatchObject({
      value: { tabId: "tab-1", state: RightPanelState.BOT_HOME_CLOSED },
    });
    client.updatePreferences({ theme: "light", density: "compact", reducedMotion: true });
    client.updateShortcuts('{"version":3}');
    client.notifyWebSurfaceReady("/payments/tasks", 1);

    expect(sent.map((m) => m.payload.case)).toEqual([
      "openLivePreview",
      "openTerminalPane",
      "reportWebRoute",
      "reportRightPanel",
      "updatePreferences",
      "updateShortcuts",
      "webSurfaceReady",
    ]);

    deliver({
      requestId: "",
      payload: {
        case: "navigateWebSurface",
        value: { tabId: "tab-1", route: "/payments/tasks", activate: true, peek: false },
      },
    });
    deliver({ requestId: "", payload: { case: "closeWebTab", value: { tabId: "tab-1" } } });
    deliver({
      requestId: "",
      payload: {
        case: "syncPreferences",
        value: {
          theme: ThemePreference.LIGHT,
          density: DensityPreference.COMPACT,
          reducedMotion: true,
        },
      },
    });
    deliver({
      requestId: "",
      payload: {
        case: "syncShortcuts",
        value: { preferencesJson: '{"version":3}', globalKeystrokes: ["cmd+k", "cmd+w"] },
      },
    });
    deliver({
      requestId: "",
      payload: {
        case: "focusWebSurface",
        value: { tabId: "tab-1", restoreCaret: true, generation: 4n, route: "/payments/tasks" },
      },
    });
    deliver({
      requestId: "",
      payload: {
        case: "webFocusState",
        value: { pageFocused: false, generation: 3n },
      },
    });

    expect(navigated).toEqual([
      { tabId: "tab-1", route: "/payments/tasks", activate: true, peek: false },
    ]);
    expect(closed).toEqual(["tab-1"]);
    expect(syncedPrefs).toEqual([{ theme: "light", density: "compact", reducedMotion: true }]);
    expect(syncedShortcuts).toEqual([
      { preferencesJson: '{"version":3}', globalKeystrokes: ["cmd+k", "cmd+w"] },
    ]);
    expect(focused).toEqual([
      {
        tabId: "tab-1",
        restoreCaret: true,
        generation: 4,
        route: "/payments/tasks",
      },
    ]);
    expect(focusStates).toEqual([{ pageFocused: false, generation: 3 }]);

    deliver({ requestId: "", payload: { case: "toggleRightPanel", value: { tabId: "tab-1" } } });
    expect(toggled).toEqual(["tab-1"]);

    const found = vi.fn();
    const stopFinding = client.onFindInView(found);
    const find = { requestId: "", payload: { case: "findInView", value: {} } } as const;
    deliver(find);
    stopFinding();
    deliver(find);
    expect(found).toHaveBeenCalledTimes(1);

    const answers: string[] = [];
    const stop = client.onConnectorSignInReturned((answer) => answers.push(answer));
    const returned = {
      case: "connectorSignInReturned",
      value: { answer: "code=c&state=s" },
    } as const;
    deliver({ requestId: "", payload: returned });
    stop();
    deliver({ requestId: "", payload: returned });
    expect(answers).toEqual(["code=c&state=s"]);

    const asked = vi.fn();
    const stopAsking = client.onSendKeptMessages(asked);
    deliver({ requestId: "", payload: { case: "sendKeptMessages", value: {} } });
    stopAsking();
    deliver({ requestId: "", payload: { case: "sendKeptMessages", value: {} } });
    expect(asked).toHaveBeenCalledOnce();

    client.dispose();
  });

  test("pushes Explainer summary and handles PaletteSearch request/response round-trip", () => {
    const { transport, sent, deliver } = createTestTransport();
    const client = createDesktopBridgeClient(transport);

    const searchRequests: DesktopBridgePaletteSearchRequestEvent[] = [];
    client.onPaletteSearchRequest((req) => {
      searchRequests.push(req);
      client.respondPaletteSearch({
        requestId: req.requestId,
        query: req.query,
        items: [
          {
            kind: "explainer",
            id: "exp-1",
            title: "How auth works",
            subtitle: "Explainer",
            route: "/explainers/exp-1",
            unread: true,
          },
          {
            kind: "task",
            id: "task-9",
            title: "Ship SIGO-1106",
            subtitle: "Payments",
            route: "/payments/tasks/PAY-9",
            workspaceId: "ws-1",
            workspaceName: "Payments",
            labels: [{ name: "Auth", color: "label-blue" }],
          },
        ],
      });
    });

    client.reportExplainerSummary({ available: true, count: 3, hasUnread: true });
    client.reportExplainerSummary({ available: false, count: 0, hasUnread: true });
    client.reportWaitingMentions(true);
    client.reportUnsyncedChanges({ changes: 3, syncStopped: true });
    client.reportKeptMessages(2);
    client.requestDesktopUpdate();

    deliver({
      requestId: "ps-42",
      payload: {
        case: "paletteSearchRequest",
        value: { query: "auth", limit: 10 },
      },
    });

    expect(searchRequests).toEqual([{ requestId: "ps-42", query: "auth", limit: 10 }]);
    client.searchEverywhere("payout");
    client.reportFindInView(true);
    expect(sent.map((m) => m.payload.case)).toEqual([
      "reportExplainerSummary",
      "reportExplainerSummary",
      "reportWaitingMentions",
      "reportUnsyncedChanges",
      "reportKeptMessages",
      "requestDesktopUpdate",
      "paletteSearchResponse",
      "searchEverywhere",
      "reportFindInView",
    ]);
    expect(sent[8]?.payload).toMatchObject({ value: { available: true } });
    expect(sent[7]?.payload).toMatchObject({ value: { query: "payout" } });
    expect(sent[0]?.payload).toMatchObject({
      case: "reportExplainerSummary",
      value: { available: true, count: 3, hasUnread: true },
    });
    // Unavailable summary coerces hasUnread to false.
    expect(sent[1]?.payload).toMatchObject({
      case: "reportExplainerSummary",
      value: { available: false, count: 0, hasUnread: false },
    });
    expect(sent[2]?.payload).toMatchObject({ value: { waiting: true } });
    expect(sent[3]?.payload).toMatchObject({ value: { changes: 3, syncStopped: true } });
    expect(sent[4]?.payload).toMatchObject({ value: { count: 2 } });
    expect(sent[6]).toMatchObject({
      requestId: "ps-42",
      payload: {
        case: "paletteSearchResponse",
        value: {
          query: "auth",
          items: [
            expect.objectContaining({ id: "exp-1", route: "/explainers/exp-1" }),
            expect.objectContaining({
              id: "task-9",
              workspaceId: "ws-1",
              labels: [expect.objectContaining({ name: "Auth", color: "label-blue" })],
            }),
          ],
        },
      },
    });

    client.dispose();
  });

  test("tells how far native is with an update", () => {
    const { transport, deliver } = createTestTransport();
    const client = createDesktopBridgeClient(transport);
    const updates: DesktopBridgeUpdate[] = [];
    const stop = client.onDesktopUpdate((update) => updates.push(update));
    const push = (phase: DesktopUpdatePhase, version = "", percent = 0) =>
      deliver({
        requestId: "",
        payload: { case: "syncDesktopUpdate", value: { phase, version, percent } },
      });
    push(DesktopUpdatePhase.DOWNLOADING, "0.2.0", 45);
    push(DesktopUpdatePhase.READY, "0.2.0");
    push(DesktopUpdatePhase.UP_TO_DATE);
    // A later native could name a phase that this page does not know.
    push(DesktopUpdatePhase.UNSPECIFIED);
    stop();
    push(DesktopUpdatePhase.OFF);
    expect(updates).toEqual([
      { phase: "downloading", version: "0.2.0", percent: 45 },
      { phase: "ready", version: "0.2.0" },
      { phase: "up-to-date" },
      { phase: "idle" },
    ]);
  });
});
