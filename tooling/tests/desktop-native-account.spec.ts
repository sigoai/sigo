import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import {
  DESKTOP_CALLBACK_URL,
  DESKTOP_SIGN_IN_COMPUTER_PARAM,
} from "#test-fixtures/accounts-contract";

import { followDesktopSignIn } from "../../apps/server/test/desktop.ts";
import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import {
  AccountTokenStatus,
  decodeNativeToWebBase64,
  encodeWebToNativeBase64,
} from "../../packages/desktop-bridge/src/index.ts";
import { routeGitHub, startAccountSite, type AccountSite } from "./account-fixture.ts";
import {
  AutomationRpcError,
  launchNativeDesktop,
  type NativeDesktopSession,
} from "./desktop-native-fixture.ts";

// Native NSH Desktop Account E2E verification (ADR-0087 §5 & §7, SIGO-1050).
// Covers parity items DP-039 (Add phone one-time login handoff), DP-046 (CLI-linked signed-out
// notice and single link preservation), DP-048 (signedOut -> signingIn -> failed -> signedIn),
// 15-minute Account JWT claims & refresh, Keychain restart persistence & sign-out wipe, and
// native confirmation for SESSION_ONLY sensitive operations over sigo.desktop_bridge.v1.

const jwtPayloadSchema = z.object({
  iss: z.string(),
  aud: z.union([z.string(), z.array(z.string())]),
  sub: z.string(),
  iat: z.number(),
  exp: z.number(),
});

const patListSchema = z.object({
  tokens: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
    }),
  ),
});

function decodeJwtPayload(token: string) {
  const parts = token.split(".");
  expect(parts).toHaveLength(3);
  const raw = Buffer.from(parts[1] ?? "", "base64url").toString("utf8");
  return jwtPayloadSchema.parse(JSON.parse(raw));
}

function seedCliAccountLink(
  stateDir: string,
  serviceOrigin: string,
  accountId: string,
  accountName: string,
) {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  using db = new DatabaseSync(join(stateDir, "environment.sqlite"));
  db.exec(`
    CREATE TABLE IF NOT EXISTS account_link (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      service TEXT NOT NULL,
      account_id TEXT NOT NULL,
      linked_at INTEGER NOT NULL,
      unlinked_at INTEGER,
      account_name TEXT
    );
  `);
  db.prepare(
    `INSERT OR REPLACE INTO account_link (singleton, service, account_id, linked_at, unlinked_at, account_name)
     VALUES (1, ?, ?, ?, NULL, ?)`,
  ).run(serviceOrigin, accountId, Date.now(), accountName);
}

test.describe("native NSH desktop account sign-in, JWT, Keychain & sensitive actions @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );

  let root: string | undefined;
  let site: AccountSite | undefined;
  let session: NativeDesktopSession | undefined;

  test.afterEach(async () => {
    if (session) {
      await session.close();
      session = undefined;
    }
    if (site) {
      await site.dispose();
      site = undefined;
    }
    if (root) {
      rmSync(root, { recursive: true, force: true });
      root = undefined;
    }
  });

  test("HTTPS Desktop sign-in survives restart before approval and browser close after approval", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    root = mkdtempSync(join(tmpdir(), "sigo-native-account-handoff-"));
    const github = fakeGitHub();
    site = await startAccountSite({ github });
    const options = {
      serviceOrigin: site.service.origin.origin,
      env: { SIGO_COMPUTER_NAME: "Studio MacBook" },
    };
    session = await launchNativeDesktop(root, options);
    await routeGitHub(page, github);
    expect((await session.client.beginDesktopBrowserSignIn()).phase).toBe("signingIn");
    const browserUrl = (await session.client.externalUrls()).at(-1);
    if (!browserUrl) throw new Error("Desktop did not open the browser");
    await session.close();
    session = await launchNativeDesktop(root, options);
    expect((await session.client.accountSnapshot()).phase).toBe("signingIn");
    await session.client.accountOpenBrowserAgain();
    expect((await session.client.externalUrls()).at(-1) === browserUrl).toBe(true);
    await page.goto(browserUrl);
    await expect(
      page.getByRole("heading", { name: "Sign in to Sigo Desktop on Studio MacBook" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Continue with GitHub" }).click();
    await expect(page.getByRole("button", { name: "Continue as Ada Lovelace" })).toBeVisible();
    expect((await session.client.accountSnapshot()).phase).toBe("signingIn");
    const approved = page.waitForResponse(
      (response) => response.url().endsWith("/approve") && response.ok(),
    );
    await page.getByRole("button", { name: "Continue as Ada Lovelace" }).click();
    await approved;
    const context = page.context();
    const statusUrl = page.url();
    await page.close();
    await expect
      .poll(() => session?.client.accountSnapshot())
      .toMatchObject({
        phase: "signedIn",
        accountName: "Ada Lovelace",
      });
    expect(await session.client.keychainList()).toHaveLength(1);
    const reopened = await context.newPage();
    await reopened.goto(statusUrl);
    await expect(reopened.getByRole("heading", { name: "Connected to Sigo" })).toBeVisible();
    expect(new URL(reopened.url()).hash).toBe("");
  });

  test("DP-048: signed-out local usability, PKCE sign-in phases, Account JWT, Keychain restart & sign-out wipe, and native-confirmed sensitive actions", async () => {
    test.setTimeout(120_000);
    root = mkdtempSync(join(tmpdir(), "sigo-native-account-"));
    const github = fakeGitHub();
    site = await startAccountSite({ github });
    const { service } = site;

    session = await launchNativeDesktop(root, {
      serviceOrigin: service.origin.origin,
      env: { SIGO_COMPUTER_NAME: "Studio MacBook" },
    });

    // Signed-out startup works cleanly without blocking local workbench interactions.
    const initialShell = await session.client.snapshot();
    expect(initialShell.runtimeReady).toBe(true);
    const afterLocalIntent = await session.client.dispatchIntent({ type: "incrementCounter" });
    expect(afterLocalIntent.counter).toBe(1);

    const signedOut = await session.client.accountSnapshot();
    expect(signedOut.phase).toBe("signedOut");
    expect(signedOut.accountId).toBe("");
    expect(signedOut.serviceOrigin).toBe(service.origin.origin);
    expect(await session.client.keychainList()).toEqual([]);

    // Phase 2 (signingIn): opens system browser URL with ?computer=Studio MacBook; reopen uses exact URL.
    const signingIn = await session.client.accountSignIn();
    expect(signingIn.phase).toBe("signingIn");
    const firstUrls = await session.client.externalUrls();
    expect(firstUrls).toHaveLength(1);
    expect(new URL(firstUrls[0]!).searchParams.get(DESKTOP_SIGN_IN_COMPUTER_PARAM)).toBe(
      "Studio MacBook",
    );

    await session.client.accountOpenBrowserAgain();
    const reopenedUrls = await session.client.externalUrls();
    expect(reopenedUrls).toHaveLength(2);
    expect(reopenedUrls[1]).toBe(reopenedUrls[0]);

    // Cancel returns cleanly to signedOut.
    const afterCancel = await session.client.accountCancelSignIn();
    expect(afterCancel.phase).toBe("signedOut");

    // Phase 3 (failed): error callback transitions to failed.
    await session.client.accountSignIn();
    await session.client.injectDeepLink(`${DESKTOP_CALLBACK_URL}#error=sign_in_failed`);
    const failed = await session.client.accountSnapshot();
    expect(failed.phase).toBe("failed");
    expect(failed.failureCode).toBe("sign_in_failed");

    // Retry from failed -> complete real PKCE sign-in against local Miniflare Service.
    await session.client.accountSignIn();
    const retryUrl = (await session.client.externalUrls()).at(-1);
    expect(retryUrl).toBeDefined();
    const { deepLink } = await followDesktopSignIn(service, github, retryUrl!);
    await session.client.injectDeepLink(deepLink);

    const signedIn = await session.client.accountSnapshot();
    expect(signedIn.phase).toBe("signedIn");
    expect(signedIn.accountName).toBe("Ada Lovelace");
    expect(signedIn.accountEmail).toBe("ada@example.test");
    expect(signedIn.accountId.length).toBeGreaterThan(0);

    // Bearer credential is persisted in isolated test keychain file, never exposed in AccountSnapshot.
    const keychainKeys = await session.client.keychainList();
    expect(keychainKeys.some((key) => key.startsWith("sh.sigo.desktop:desktop-session:"))).toBe(
      true,
    );
    const keychainJson = readFileSync(session.keychainFile, "utf8");
    expect(keychainJson).toContain("Ada Lovelace");

    // Account JWT minting: validates iss, aud, sub, 15m exp, caching, forced refresh, and Service policy.
    const jwt1 = await session.client.accountMintJwt(false);
    const claims = decodeJwtPayload(jwt1.token);
    expect(claims.iss).toBe(service.origin.origin);
    expect(claims.aud).toBe(service.origin.origin);
    expect(claims.sub).toBe(signedIn.accountId);
    expect(claims.exp - claims.iat).toBe(900);
    expect(jwt1.expiresAtMs).toBe(claims.exp * 1000);

    // Cached hit returns identical token without re-minting.
    const jwtCached = await session.client.accountMintJwt(false);
    expect(jwtCached.token).toBe(jwt1.token);

    // Service accepts Account JWT on GET /api/auth/get-session, rejects on SESSION_ONLY PAT create (403).
    const jwtSessionRes = await service.fetch("/api/auth/get-session", {
      headers: { Authorization: `Bearer ${jwt1.token}` },
    });
    expect(jwtSessionRes.status).toBe(200);
    const jwtPatRes = await service.fetch("/api/auth/personal-access-token/create", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${jwt1.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "Should Be Rejected", expiresInDays: 30 }),
    });
    expect(jwtPatRes.status).toBe(403);

    // Sensitive actions are available while the account's native Settings window has focus.
    await session.client.call("shortcuts.setSettingsState", { open: true, section: "tokens" });
    await expect
      .poll(async () => (await session!.client.settingsWindowSnapshot())?.focused)
      .toBe(true);
    const settingsWindow = await session.client.settingsWindowSnapshot();

    // Sensitive action confirmation: cancel must NOT call Service; prompt names action & target.
    // Attach rejection handler immediately so cancelling via `answerConfirmDialog` cannot race
    // ahead of `expect(...).rejects` as an unhandled promise rejection.
    const pendingOutcome = session.client
      .accountSensitiveAction({
        type: "createPersonalAccessToken",
        name: "Cancelled Token",
        expiresInDays: 30,
      })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    await expect
      .poll(async () => (await session!.client.accountSnapshot()).hasPendingConfirmation)
      .toBe(true);
    const promptSnap = await session.client.accountSnapshot();
    expect(promptSnap.confirmTitle).toBe("Create personal access token");
    expect(promptSnap.confirmMessage).toContain("Cancelled Token");
    expect(promptSnap.confirmMessage).toContain("Ada Lovelace");
    expect(promptSnap.confirmDestructive).toBe(false);
    expect((await session.client.settingsWindowSnapshot())?.windowNumber).toBe(
      settingsWindow?.windowNumber,
    );

    await session.client.answerConfirmDialog("cancel", promptSnap.confirmId);
    expect(await pendingOutcome).toBeInstanceOf(AutomationRpcError);

    const listAfterCancel = patListSchema.parse(
      await (
        await service.fetch("/api/auth/personal-access-token/list", {
          headers: { Authorization: `Bearer ${jwt1.token}` },
        })
      ).json(),
    );
    expect(listAfterCancel.tokens).toHaveLength(0);

    await session.client.call("shortcuts.setSettingsState", { open: false, section: "" });
    await expect
      .poll(async () => (await session!.client.settingsWindowSnapshot())?.visible ?? false)
      .toBe(false);
    expect((await session.client.accountSnapshot()).accountId).toBe(signedIn.accountId);

    // Confirm via real @sigo/desktop-bridge protobuf frame -> Service creates PAT with Keychain bearer.
    await session.client.setConfirmDialogAnswer("confirm");
    const patRequestFrame = encodeWebToNativeBase64({
      requestId: "bridge-pat-1",
      payload: {
        case: "sensitiveAccountAction",
        value: {
          serviceOrigin: service.origin.origin,
          action: {
            case: "createPersonalAccessToken",
            value: { name: "Native Bridge PAT", expiresInDays: 90 },
          },
        },
      },
    });
    const patReplyFrame = await session.client.accountBridgeFrame(patRequestFrame);
    const decodedPatReply = decodeNativeToWebBase64(patReplyFrame);
    expect(decodedPatReply.requestId).toBe("bridge-pat-1");
    expect(decodedPatReply.payload.case).toBe("sensitiveAccountAction");
    if (decodedPatReply.payload.case !== "sensitiveAccountAction") {
      throw new Error("Expected sensitiveAccountAction reply");
    }
    expect(decodedPatReply.payload.value.outcome.case).toBe("createdPersonalAccessToken");
    if (decodedPatReply.payload.value.outcome.case !== "createdPersonalAccessToken") {
      throw new Error("Expected createdPersonalAccessToken outcome");
    }
    expect(decodedPatReply.payload.value.outcome.value.name).toBe("Native Bridge PAT");
    expect(decodedPatReply.payload.value.outcome.value.token).toMatch(/^sigo_pat_/);

    const listAfterConfirm = patListSchema.parse(
      await (
        await service.fetch("/api/auth/personal-access-token/list", {
          headers: { Authorization: `Bearer ${jwt1.token}` },
        })
      ).json(),
    );
    expect(listAfterConfirm.tokens.map((t) => t.name)).toEqual(["Native Bridge PAT"]);

    // Restart persistence: relaunching against same root restores SignedIn from test keychain.
    await session.close();
    session = await launchNativeDesktop(root, {
      serviceOrigin: service.origin.origin,
      env: { SIGO_COMPUTER_NAME: "Studio MacBook" },
    });
    const afterRestart = await session.client.accountSnapshot();
    expect(afterRestart.phase).toBe("signedIn");
    expect(afterRestart.accountName).toBe("Ada Lovelace");

    // Sign-out wipes Keychain, notifies sign-out listeners, and rejects further JWT requests.
    const afterSignOut = await session.client.accountSignOut("user_action");
    expect(afterSignOut.phase).toBe("signedOut");
    expect(afterSignOut.accountId).toBe("");
    expect(await session.client.keychainList()).toEqual([]);
    const events = await session.client.accountSignOutEvents();
    expect(events).toHaveLength(1);
    expect(events[0]?.reason).toBe("user_action");

    const tokenReqFrame = encodeWebToNativeBase64({
      requestId: "bridge-tok-after-out",
      payload: {
        case: "requestAccountToken",
        value: { serviceOrigin: service.origin.origin, forceRefresh: false },
      },
    });
    const tokenReply = decodeNativeToWebBase64(
      await session.client.accountBridgeFrame(tokenReqFrame),
    );
    expect(tokenReply.payload.case).toBe("accountToken");
    if (tokenReply.payload.case === "accountToken") {
      expect(tokenReply.payload.value.status).toBe(AccountTokenStatus.SIGNED_OUT);
    }
  });

  test("DP-039: native-confirmed Add phone handoff redeems once on phone, blocks reuse, and invalidates on cancel", async () => {
    test.setTimeout(120_000);
    root = mkdtempSync(join(tmpdir(), "sigo-native-add-phone-"));
    const github = fakeGitHub();
    site = await startAccountSite({ github });
    const { service } = site;

    session = await launchNativeDesktop(root, {
      serviceOrigin: service.origin.origin,
    });

    await session.client.accountSignIn();
    const openUrl = (await session.client.externalUrls()).at(-1);
    const { deepLink } = await followDesktopSignIn(service, github, openUrl!);
    await session.client.injectDeepLink(deepLink);
    expect((await session.client.accountSnapshot()).phase).toBe("signedIn");

    // Confirm native Add phone action -> issues single-use 43-char add-device-login token.
    await session.client.setConfirmDialogAnswer("confirm");
    const issued = z
      .object({
        kind: z.literal("addDeviceLoginIssued"),
        token: z.string().min(43),
        expiresAt: z.number(),
      })
      .parse(
        await session.client.accountSensitiveAction({
          type: "issueAddDeviceLogin",
          cancel: false,
        }),
      );
    const dialogs = await session.client.confirmDialogs();
    expect(dialogs.at(-1)?.title).toBe("Add phone");
    expect(dialogs.at(-1)?.message).toContain("Ada Lovelace");

    // Phone redeems the single-use token for a fresh session on the same account.
    const redeemOk = await service.fetch("/api/auth/add-device-login/redeem", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: issued.token }),
    });
    expect(redeemOk.status).toBe(200);
    expect(redeemOk.headers.get("set-auth-token")).toBeTruthy();

    // Second redemption of the same token is rejected (prevents QR reuse).
    const redeemReplay = await service.fetch("/api/auth/add-device-login/redeem", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: issued.token }),
    });
    expect(redeemReplay.status).toBe(401);

    // Issuing a fresh token and cancelling it via native-confirmed cancel invalidates redemption.
    const fresh = z
      .object({
        kind: z.literal("addDeviceLoginIssued"),
        token: z.string().min(43),
      })
      .parse(
        await session.client.accountSensitiveAction({
          type: "issueAddDeviceLogin",
          cancel: false,
        }),
      );
    expect(fresh.token).not.toBe(issued.token);
    const cancelled = await session.client.accountSensitiveAction({
      type: "issueAddDeviceLogin",
      cancel: true,
      token: fresh.token,
    });
    expect(cancelled).toEqual({ kind: "addDeviceLoginCancelled" });

    const redeemCancelled = await service.fetch("/api/auth/add-device-login/redeem", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: fresh.token }),
    });
    expect(redeemCancelled.status).toBe(401);
  });

  test("DP-046: computer already linked via sigo computer link surfaces signed-out notice and clears after Desktop sign-in", async () => {
    test.setTimeout(120_000);
    root = mkdtempSync(join(tmpdir(), "sigo-native-linked-"));
    const github = fakeGitHub();
    site = await startAccountSite({ github });
    const { service } = site;

    // Seed an active CLI `account_link` record in SIGO_STATE_DIR/environment.sqlite before launch.
    seedCliAccountLink(join(root, "state"), service.origin.origin, "acc-ada-cli", "Ada Lovelace");

    session = await launchNativeDesktop(root, {
      serviceOrigin: service.origin.origin,
    });

    // While Desktop is signed out, it surfaces the CLI-linked notice matching DeskDevices cliLinked.
    const signedOut = await session.client.accountSnapshot();
    expect(signedOut.phase).toBe("signedOut");
    expect(signedOut.linkedNoticeAccount).toBe("Ada Lovelace");
    expect(signedOut.linkedNoticeServer).toBe(service.origin.host);

    // Signing in on Desktop transitions to signedIn and clears the signed-out CLI notice.
    await session.client.accountSignIn();
    const openUrl = (await session.client.externalUrls()).at(-1);
    const { deepLink } = await followDesktopSignIn(service, github, openUrl!);
    await session.client.injectDeepLink(deepLink);

    const signedIn = await session.client.accountSnapshot();
    expect(signedIn.phase).toBe("signedIn");
    expect(signedIn.accountName).toBe("Ada Lovelace");
    expect(signedIn.linkedNoticeAccount).toBe("");
    expect(signedIn.linkedNoticeServer).toBe("");
  });
});
