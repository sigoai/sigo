import { ACCOUNT_SESSIONS_PATH, accountSessionMetadataListSchema } from "@sigo/accounts/contract";
import { expect, test } from "vitest";
import { z } from "zod";

import { createTestAccount } from "./accounts.ts";
import { createDesktopPkce } from "./desktop.ts";
import { fakeGitHub } from "./fake-github.ts";
import { CookieJar, startService, type TestService } from "./service.ts";

const path = "/v1/cli/sign-in-requests";
const created = z.object({ requestId: z.string(), browserUrl: z.url() });
const signedIn = z
  .object({
    user: z.object({ id: z.string() }),
    session: z.object({ id: z.string(), appSession: z.boolean() }),
  })
  .nullable();
const credential = z.object({ state: z.literal("claimed"), bearer: z.string() });

function post(service: TestService, suffix: string, body: object) {
  return service.fetch(path + suffix, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("CLI sign-in on a Service without Web issues one independent, ordinary Account session", async () => {
  const github = fakeGitHub();
  const service = await startService({ outbound: github.outbound, webOrigin: null });
  try {
    const { challenge, verifier } = createDesktopPkce();
    const unsupported = await post(service, "", { version: 2, challenge });
    expect(unsupported.status).toBe(426);
    expect(await unsupported.json()).toEqual({ code: "unsupported_version", version: 1 });

    const start = await post(service, "", { version: 1, challenge });
    expect(start.status).toBe(201);
    const { requestId, browserUrl } = created.parse(await start.json());
    const claim = (proof: string) => post(service, `/${requestId}/claim`, { verifier: proof });
    expect(await (await claim(verifier)).json()).toEqual({ state: "waiting" });
    expect((await claim(createDesktopPkce().verifier)).status).toBe(404);

    const jar = new CookieJar();
    const navigate = async (url: URL) => {
      const response = await service.fetch(url.pathname + url.search, {
        headers: { cookie: jar.header() },
      });
      jar.store(response);
      return response;
    };
    const redirect = (response: Response) =>
      new URL(response.headers.get("location") ?? "", service.origin);
    const browserPage = new URL(browserUrl);
    const choose = await navigate(browserPage);
    expect(await choose.text()).toContain("Continue with GitHub");
    const provider = new URL(browserPage);
    provider.pathname += "/github";
    const authorize = redirect(await navigate(provider));
    const callback = new URL(authorize.searchParams.get("redirect_uri") ?? "");
    callback.searchParams.set("state", authorize.searchParams.get("state") ?? "");
    callback.searchParams.set("code", github.authorize());
    const oauth = redirect(await navigate(callback));
    const result = await navigate(redirect(await navigate(oauth)));
    expect(result.status).toBe(200);
    expect(await result.text()).toContain("Approve CLI sign-in");
    expect(await (await claim(verifier)).json()).toEqual({ state: "waiting" });
    const approve = await service.fetch(path + "/approve", {
      method: "POST",
      headers: {
        Origin: service.origin.origin,
        cookie: jar.header(),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: oauth.searchParams.toString(),
    });
    expect(approve.status).toBe(303);
    expect(await (await navigate(redirect(approve))).text()).toContain("Return to your terminal");

    const claims = await Promise.all([claim(verifier), claim(verifier)]);
    const [first, second] = await Promise.all(
      claims.map(async (response) => credential.parse(await response.json()).bearer),
    );
    expect(first).toBeDefined();
    expect(second).toBe(first);
    const headers = { Authorization: `Bearer ${first}` };
    const browserHeaders = { cookie: jar.header() };
    const session = async (requestHeaders: Record<string, string>) =>
      signedIn.parse(
        await (await service.fetch("/api/auth/get-session", { headers: requestHeaders })).json(),
      );
    const browser = await session(browserHeaders);
    const cli = await session(headers);
    expect(cli?.user.id).toBe(browser?.user.id);
    expect(cli?.session.id).not.toBe(browser?.session.id);
    expect(cli?.session.appSession).toBe(false);
    expect(browser?.session.appSession).toBe(true);

    const sessions = await service.fetch(ACCOUNT_SESSIONS_PATH, { headers });
    expect(sessions.status).toBe(200);
    const metadata = accountSessionMetadataListSchema.parse(await sessions.json());
    expect(metadata.map(({ id }) => id)).toEqual([cli?.session.id]);
    const [cliMetadata] = metadata;
    expect(cliMetadata && cliMetadata.expiresAt - cliMetadata.createdAt).toBe(7 * 24 * 60 * 60_000);
    const crossChannel = await service.fetch(`${ACCOUNT_SESSIONS_PATH}/${browser?.session.id}`, {
      method: "DELETE",
      headers,
    });
    expect(crossChannel.status).toBe(404);
    expect((await session(browserHeaders))?.session.id).toBe(browser?.session.id);

    expect((await service.fetch("/api/auth/sign-out", { method: "POST", headers })).status).toBe(
      200,
    );
    expect(await session(headers)).toBeNull();
    expect((await session(browserHeaders))?.session.id).toBe(browser?.session.id);
    expect((await claim(verifier)).status).toBe(404);
  } finally {
    await service.dispose();
  }
});

test("CLI browser approval on a Lark-enabled Service requires the displayed Account and explicit confirmation", async () => {
  const service = await startService({ bindings: { SIGO_LARK_ENABLED: "true" } });
  try {
    const { challenge, verifier } = createDesktopPkce();
    const { requestId, browserUrl } = created.parse(
      await (await post(service, "", { version: 1, challenge })).json(),
    );
    const browser = new URL(browserUrl);
    const redirect = await service.fetch(browser.pathname + browser.search, { redirect: "manual" });
    const target = new URL(z.url().parse(redirect.headers.get("location")));
    expect(target.origin).toBe(service.webOrigin);
    expect(target.searchParams.get("cli_request")).toBe(requestId);

    const user = await createTestAccount(await service.d1());
    const approve = (accountId: string) =>
      service.fetch(path + "/" + requestId + "/approve", {
        method: "POST",
        headers: {
          Origin: service.webOrigin,
          "Content-Type": "application/json",
          Authorization: "Bearer " + user.sessionToken,
        },
        body: JSON.stringify({ accountId }),
      });
    const claim = () => post(service, "/" + requestId + "/claim", { verifier });
    expect((await approve("different")).status).toBe(409);
    expect(await (await claim()).json()).toEqual({ state: "waiting" });
    expect((await approve(user.accountId)).status).toBe(200);
    expect((await approve(user.accountId)).status).toBe(409);
    expect(credential.parse(await (await claim()).json()).bearer).toBeTruthy();
  } finally {
    await service.dispose();
  }
});
