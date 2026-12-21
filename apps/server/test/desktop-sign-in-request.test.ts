import {
  ACCOUNT_SESSIONS_PATH,
  accountSessionMetadataListSchema,
  accountSessionSchema,
} from "@sigo/accounts/contract";
import { ACCOUNT_ENVIRONMENTS_PATH } from "@sigo/relay/contract";
import { expect, test } from "vitest";
import { z } from "zod";

import { createDesktopPkce } from "./desktop.ts";
import { fakeGitHub } from "./fake-github.ts";
import { CookieJar, startService, type TestService } from "./service.ts";
import { signInOnWeb } from "./web-sign-in.ts";

const path = "/v1/desktop/sign-in-requests";
const started = z.object({ requestId: z.string(), browserUrl: z.url() });
const credential = z.object({ bearer: z.string() });

function post(service: TestService, suffix: string, body: object, bearer?: string) {
  return service.fetch(path + suffix, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(bearer && { Authorization: `Bearer ${bearer}` }),
    },
    body: JSON.stringify(body),
  });
}

async function accountIdFor(service: TestService, bearer: string) {
  const response = await service.fetch("/api/auth/get-session", {
    headers: { Authorization: `Bearer ${bearer}` },
  });
  const session = accountSessionSchema.parse(await response.json());
  if (!session) throw new Error("Expected signed-in browser Account");
  return session.user.id;
}

test("Desktop approval issues one inactive session and confirmation activates it atomically", async () => {
  const github = fakeGitHub();
  let provider = github;
  const service = await startService({ outbound: (request) => provider.outbound(request) });
  try {
    const pkce = createDesktopPkce();
    const created = await post(service, "", {
      version: 1,
      challenge: pkce.challenge,
      computer: "Studio",
    });
    expect(created.status).toBe(201);
    const { requestId, browserUrl } = started.parse(await created.json());
    expect(new URL(browserUrl).origin).toBe(service.origin.origin);
    const requestPath = `/${requestId}`;
    const browser = () => service.fetch(path + requestPath);
    const poll = (verifier: string) => post(service, requestPath + "/claim", { verifier });
    expect(await (await poll(pkce.verifier)).json()).toEqual({ state: "waiting" });
    expect((await poll(createDesktopPkce().verifier)).status).toBe(404);

    const web = await signInOnWeb(service, github);
    const accountId = await accountIdFor(service, web);
    expect(
      (await post(service, requestPath + "/approve", { accountId: "different-account" }, web))
        .status,
    ).toBe(409);
    expect((await post(service, requestPath + "/approve", { accountId }, web)).status).toBe(200);
    expect(await (await browser()).json()).toEqual({ state: "approved", computer: "Studio" });
    const claims = await Promise.all([poll(pkce.verifier), poll(pkce.verifier)]);
    const [desktop, repeated] = await Promise.all(
      claims.map(async (response) => credential.parse(await response.json()).bearer),
    );
    expect(desktop).toBeDefined();
    expect(repeated).toBe(desktop);
    const headers = { Authorization: `Bearer ${desktop}` };
    expect((await service.fetch(ACCOUNT_ENVIRONMENTS_PATH, { headers })).status).toBe(401);
    expect(await (await browser()).json()).toEqual({ state: "approved", computer: "Studio" });

    const confirm = () => post(service, requestPath + "/confirm", { verifier: pkce.verifier });
    for (const response of await Promise.all([confirm(), confirm()])) {
      expect(await response.json()).toEqual({ state: "complete" });
    }
    expect(await (await browser()).json()).toEqual({ state: "complete", computer: "Studio" });
    expect((await service.fetch(ACCOUNT_ENVIRONMENTS_PATH, { headers })).status).toBe(200);
    const sessions = await service.fetch(ACCOUNT_SESSIONS_PATH, {
      headers: { Authorization: `Bearer ${web}` },
    });
    expect(sessions.status).toBe(200);
    const listed = accountSessionMetadataListSchema.parse(await sessions.json());
    const desktopMetadata = listed.find(({ id }) => id === requestId);
    const webMetadata = listed.find(({ id }) => id !== requestId);
    expect(listed).toHaveLength(2);
    expect(desktopMetadata && desktopMetadata.expiresAt - desktopMetadata.createdAt).toBe(
      7 * 24 * 60 * 60_000,
    );
    expect(webMetadata && webMetadata.expiresAt - webMetadata.createdAt).toBe(7 * 24 * 60 * 60_000);
    for (const legacyPath of ["/api/auth/list-sessions", "/api/auth/list-sessions/"]) {
      const retired = await service.fetch(legacyPath, {
        headers: { Authorization: `Bearer ${web}` },
      });
      expect(retired.status).toBe(410);
      expect(await retired.json()).toEqual({ code: "session_list_replaced" });
    }
    const active = accountSessionSchema.parse(
      await (await service.fetch("/api/auth/get-session", { headers })).json(),
    );
    expect(active?.user.id).toBe(accountId);
    expect(desktop).not.toBe(web);
    expect(
      (
        await service.fetch("/api/auth/get-session", {
          headers: { Authorization: `Bearer ${web}` },
        })
      ).status,
    ).toBe(200);
    provider = fakeGitHub({
      id: 24,
      login: "grace",
      name: "Grace Hopper",
      email: "grace@example.test",
    });
    const otherAccount = await signInOnWeb(service, provider);
    expect(await accountIdFor(service, otherAccount)).not.toBe(accountId);
    const revoke = (bearer: string) =>
      service.fetch(`${ACCOUNT_SESSIONS_PATH}/${requestId}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${bearer}` },
      });
    expect((await revoke(otherAccount)).status).toBe(404);
    expect((await service.fetch(ACCOUNT_ENVIRONMENTS_PATH, { headers })).status).toBe(200);
    expect((await revoke(web)).status).toBe(204);
    expect((await service.fetch(ACCOUNT_ENVIRONMENTS_PATH, { headers })).status).toBe(401);
    expect(await accountIdFor(service, web)).toBe(accountId);
  } finally {
    await service.dispose();
  }
});

test("expired and canceled requests cannot issue or activate a Desktop session", async () => {
  const github = fakeGitHub();
  const service = await startService({ outbound: github.outbound });
  try {
    const web = await signInOnWeb(service, github);
    const accountId = await accountIdFor(service, web);
    for (const end of ["expired", "canceled"] as const) {
      const { verifier, challenge } = createDesktopPkce();
      const response = await post(service, "", { version: 1, challenge });
      const { requestId } = started.parse(await response.json());
      const request = `/${requestId}`;
      expect((await post(service, request + "/approve", { accountId }, web)).status).toBe(200);
      const claimed = await post(service, request + "/claim", { verifier });
      const { bearer } = credential.parse(await claimed.json());
      if (end === "expired") {
        const db = await service.d1();
        await db
          .prepare("UPDATE desktop_sign_in_requests SET expires_at = ? WHERE id = ?")
          .bind(Date.now() - 1, requestId)
          .run();
      } else {
        await post(service, request + "/cancel", { verifier });
      }
      for (const action of ["claim", "confirm"] as const) {
        expect(await (await post(service, `${request}/${action}`, { verifier })).json()).toEqual({
          state: end,
        });
      }
      expect(
        (
          await service.fetch(ACCOUNT_ENVIRONMENTS_PATH, {
            headers: { Authorization: `Bearer ${bearer}` },
          })
        ).status,
      ).toBe(401);
    }
  } finally {
    await service.dispose();
  }
});

test("lost claim and confirmation responses preserve one Desktop session and terminal result", async () => {
  const github = fakeGitHub();
  const service = await startService({ outbound: github.outbound });
  try {
    const web = await signInOnWeb(service, github);
    const accountId = await accountIdFor(service, web);
    const { verifier, challenge } = createDesktopPkce();
    const { requestId } = started.parse(
      await (await post(service, "", { version: 1, challenge })).json(),
    );
    const request = `/${requestId}`;
    const mutate = (action: string) => post(service, `${request}/${action}`, { verifier });
    const approve = () => post(service, request + "/approve", { accountId }, web);
    expect((await approve()).status).toBe(200);

    // The first response is intentionally discarded after the Service commits.
    await (await mutate("claim")).body?.cancel();
    const retry = credential.parse(await (await mutate("claim")).json());
    const repeated = credential.parse(await (await mutate("claim")).json());
    expect(repeated.bearer).toBe(retry.bearer);
    expect(await (await service.fetch(path + request)).json()).toEqual({ state: "approved" });

    await (await mutate("confirm")).body?.cancel();
    for (const action of ["cancel", "confirm", "claim"]) {
      expect(await (await mutate(action)).json()).toEqual({ state: "complete" });
    }
    expect((await approve()).status).toBe(409);
    expect(await accountIdFor(service, retry.bearer)).toBe(accountId);
    const sessions = await service.fetch(ACCOUNT_SESSIONS_PATH, {
      headers: { Authorization: `Bearer ${web}` },
    });
    const list = z.array(z.object({ id: z.string() })).parse(await sessions.json());
    expect(list.filter((session) => session.id === requestId)).toHaveLength(1);
  } finally {
    await service.dispose();
  }
});

test("concurrent approval, claim, confirmation and cancellation give one terminal result", async () => {
  const github = fakeGitHub();
  const service = await startService({ outbound: github.outbound });
  try {
    const web = await signInOnWeb(service, github);
    const accountId = await accountIdFor(service, web);
    for (const approveBeforeRace of [false, true]) {
      const { verifier, challenge } = createDesktopPkce();
      const { requestId } = started.parse(
        await (await post(service, "", { version: 1, challenge })).json(),
      );
      const request = `/${requestId}`;
      const mutate = (action: string) => post(service, `${request}/${action}`, { verifier });
      const approve = () => post(service, request + "/approve", { accountId }, web);
      const staged = approveBeforeRace
        ? await approve().then(async (response) => {
            if (!response.ok) throw new Error("Could not approve Desktop sign-in");
            return credential.parse(await (await mutate("claim")).json()).bearer;
          })
        : undefined;
      const [, claim, confirm, cancel] = await Promise.all([
        approve(),
        mutate("claim"),
        mutate("confirm"),
        mutate("cancel"),
      ]);
      const terminal = z
        .object({ state: z.enum(["canceled", "complete"]) })
        .parse(await cancel.json());
      expect(await (await service.fetch(path + request)).json()).toEqual(terminal);
      for (const action of ["cancel", "confirm", "claim"]) {
        expect(await (await mutate(action)).json()).toEqual(terminal);
      }
      expect((await approve()).status).toBe(409);
      const outcome = z.object({ state: z.string() }).parse(await confirm.json());
      expect(["waiting", "approved", terminal.state]).toContain(outcome.state);
      const claimed = credential.safeParse(await claim.json());
      expect(claimed.success && staged ? claimed.data.bearer : staged).toBe(staged);
      const bearer = staged ?? (claimed.success ? claimed.data.bearer : undefined);
      const sessions = await service.fetch(ACCOUNT_SESSIONS_PATH, {
        headers: { Authorization: `Bearer ${web}` },
      });
      const list = z.array(z.object({ id: z.string() })).parse(await sessions.json());
      expect(list.filter((session) => session.id === requestId)).toHaveLength(
        terminal.state === "complete" ? 1 : 0,
      );
      const headers = bearer ? { Authorization: `Bearer ${bearer}` } : {};
      expect((await service.fetch(ACCOUNT_ENVIRONMENTS_PATH, { headers })).status).toBe(
        terminal.state === "complete" ? 200 : 401,
      );
    }
  } finally {
    await service.dispose();
  }
});

test("a pruned standalone Desktop request gives browser recovery and keeps API status machine-readable", async () => {
  const service = await startService({ webOrigin: null });
  try {
    const { requestId, browserUrl } = started.parse(
      await (
        await post(service, "", {
          version: 1,
          challenge: createDesktopPkce().challenge,
        })
      ).json(),
    );
    const db = await service.d1();
    await db.prepare("DELETE FROM desktop_sign_in_requests WHERE id = ?").bind(requestId).run();
    const response = await service.fetch(new URL(browserUrl).pathname);
    expect(response.status).toBe(404);
    expect(response.headers.get("Content-Type")).toContain("text/html");
    expect(await response.text()).toContain("Start a new sign-in from Sigo Desktop.");
    expect(await (await service.fetch(`${path}/${requestId}`)).json()).toEqual({
      code: "not_found",
    });
  } finally {
    await service.dispose();
  }
});

test("standalone OAuth callback write failures show recovery without leaking callback parameters", async () => {
  const github = fakeGitHub();
  const service = await startService({ outbound: github.outbound, webOrigin: null });
  try {
    const { browserUrl } = started.parse(
      await (
        await post(service, "", {
          version: 1,
          challenge: createDesktopPkce().challenge,
        })
      ).json(),
    );
    const provider = await service.fetch(new URL(browserUrl).pathname + "/github");
    const jar = new CookieJar();
    jar.store(provider);
    const authorize = new URL(provider.headers.get("location") ?? "");
    const callback = new URL(authorize.searchParams.get("redirect_uri") ?? "");
    const code = github.authorize();
    callback.searchParams.set("state", authorize.searchParams.get("state") ?? "");
    callback.searchParams.set("code", code);
    const db = await service.d1();
    await db.exec(
      "CREATE TRIGGER fail_oauth_insert BEFORE INSERT ON account_sessions BEGIN SELECT RAISE(ABORT, 'injected'); END;",
    );
    const failed = await service.fetch(callback.pathname + callback.search, {
      headers: { cookie: jar.header() },
    });
    expect(failed.status).toBe(302);
    const location = failed.headers.get("Location");
    expect(location).toBe("/v1/web/handoff?error=server_error");
    const recovery = await service.fetch(location ?? "");
    expect(recovery.status).toBe(503);
    const page = await recovery.text();
    expect(page).toContain("Return to the app where you started sign-in");
    expect(page).not.toContain(code);
  } finally {
    await service.dispose();
  }
});
