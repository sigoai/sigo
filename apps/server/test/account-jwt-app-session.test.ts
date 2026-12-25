import { accountTokenSchema, DESKTOP_WEB_SURFACE_ORIGIN } from "@sigo/accounts/contract";
import { decodeJwt } from "jose";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";

import { seedSigningKey, signWithTestKey } from "./accounts.ts";
import { createDesktopPkce } from "./desktop.ts";
import { createEnvironment, link } from "./environments.ts";
import { fakeGitHub } from "./fake-github.ts";
import { bearer, environments, getSession, listTokens } from "./personal-access-tokens.ts";
import { CookieJar, startService, type TestService } from "./service.ts";
import { signInOnWeb } from "./web-sign-in.ts";

// Seam 1: only a signed-in app approves a public Explainer (ADR-0075). An Account JWT keeps the provenance of the session that
// minted it, so a `sigo login` session cannot approve by exchanging itself at /api/auth/token (SIGO-1313).

const MOBILE_ORIGIN = "sigo://";
const review = z.object({ token: z.uuid(), version: z.number() });
const claimed = z.object({ bearer: z.string() });

let service: TestService | undefined;
afterEach(async () => {
  await service?.dispose();
  service = undefined;
});

async function setUp() {
  const github = fakeGitHub();
  const running = await startService({
    outbound: github.outbound,
    bindings: {
      SIGO_EXPLAINERS_ENABLED: "true",
      SIGO_PUBLIC_EXPLAINERS_ENABLED: "true",
      SIGO_PUBLIC_EXPLAINERS_ORIGIN: "https://pages.sigo.sh",
    },
  });
  service = running;
  await seedSigningKey(await running.d1());
  const web = await signInOnWeb(running, github);
  return { running, github, web };
}

function post(running: TestService, path: string, body: object, headers: Record<string, string>) {
  return running.fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

/** `sigo login`: the terminal starts a request, a person approves it in the browser, and the terminal claims its own session. */
async function signInOnCli(running: TestService, github: ReturnType<typeof fakeGitHub>) {
  const path = "/v1/cli/sign-in-requests";
  const { challenge, verifier } = createDesktopPkce();
  const started = await post(running, path, { version: 1, challenge }, {});
  const { requestId, browserUrl } = z
    .object({ requestId: z.string(), browserUrl: z.url() })
    .parse(await started.json());
  const jar = new CookieJar();
  const navigate = async (url: URL) => {
    const response = await running.fetch(url.pathname + url.search, {
      headers: { cookie: jar.header() },
    });
    jar.store(response);
    return new URL(response.headers.get("location") ?? "", running.origin);
  };
  await navigate(new URL(browserUrl));
  const provider = new URL(browserUrl);
  provider.pathname += "/github";
  const authorize = await navigate(provider);
  const callback = new URL(authorize.searchParams.get("redirect_uri") ?? "");
  callback.searchParams.set("state", authorize.searchParams.get("state") ?? "");
  callback.searchParams.set("code", github.authorize());
  const oauth = await navigate(callback);
  await navigate(await navigate(oauth));
  const approved = await running.fetch(`${path}/approve`, {
    method: "POST",
    headers: {
      Origin: running.origin.origin,
      cookie: jar.header(),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: oauth.searchParams.toString(),
  });
  expect(approved.status).toBe(303);
  const claim = await post(running, `${path}/${requestId}/claim`, { verifier }, {});
  return claimed.parse(await claim.json()).bearer;
}

/** Desktop sign-in: the browser session approves the request and Desktop confirms it. */
async function signInOnDesktop(running: TestService, web: string) {
  const path = "/v1/desktop/sign-in-requests";
  const { challenge, verifier } = createDesktopPkce();
  const started = await post(running, path, { version: 1, challenge, computer: "Studio" }, {});
  const { requestId } = z.object({ requestId: z.string() }).parse(await started.json());
  const session = z
    .object({ user: z.object({ id: z.string() }) })
    .parse(await (await getSession(running, web)).json());
  const request = `${path}/${requestId}`;
  const approval = { accountId: session.user.id };
  expect((await post(running, `${request}/approve`, approval, bearer(web))).status).toBe(200);
  const claim = await post(running, `${request}/claim`, { verifier }, {});
  const { bearer: desktop } = claimed.parse(await claim.json());
  expect((await post(running, `${request}/confirm`, { verifier }, {})).status).toBe(200);
  return desktop;
}

/** Mobile sign-in through the "Add phone" QR code of an app session. */
async function signInOnMobile(running: TestService, issuer: string) {
  const path = "/api/auth/add-device-login";
  const issued = await post(running, `${path}/issue`, {}, bearer(issuer));
  const redeemed = await post(
    running,
    `${path}/redeem`,
    z.looseObject({}).parse(await issued.json()),
    {
      Origin: MOBILE_ORIGIN,
    },
  );
  const mobile = redeemed.headers.get("set-auth-token");
  if (!mobile) throw new Error("Expected a mobile session");
  return mobile;
}

async function exchange(running: TestService, session: string) {
  const response = await running.fetch("/api/auth/token", { headers: bearer(session) });
  expect(response.status).toBe(200);
  return accountTokenSchema.parse(await response.json()).token;
}

/** The JWT better-auth attaches to a session lookup, minted by the same claims as the exchange. */
async function attached(running: TestService, session: string) {
  const jwt = (await getSession(running, session)).headers.get("set-auth-jwt");
  if (!jwt) throw new Error("Expected a session lookup to attach an Account JWT");
  return jwt;
}

async function publish(running: TestService, credential: string) {
  const draft = { title: "Plan", html: "<p>Private plan.</p>", sourceNote: "Source." };
  const response = await post(running, "/v1/explainers", draft, bearer(credential));
  expect(response.status).toBe(201);
  return z.object({ id: z.uuid() }).parse(await response.json()).id;
}

function publicLink(
  running: TestService,
  id: string,
  credential: string,
  body: object,
  origin: string = running.webOrigin,
) {
  const headers = { ...bearer(credential), Origin: origin };
  return post(running, `/v1/explainers/${id}/public-link`, body, headers);
}

/** Statuses of each approval step, tried with a preview that a person already reviewed on Web. */
async function approvalStatuses(running: TestService, web: string, credential: string) {
  const id = await publish(running, web);
  const preview = await publicLink(running, id, web, { action: "review", author: false });
  const reviewed = review.parse(await preview.json());
  const status = async (command: object) =>
    (await publicLink(running, id, credential, command)).status;
  return {
    review: await status({ action: "review", author: false }),
    decline: await status({ action: "decline", requestId: crypto.randomUUID(), version: 1 }),
    approve: await status({ action: "approve", ...reviewed }),
  };
}
const REFUSED = { review: 403, decline: 403, approve: 403 };

/** Statuses of an app approving its own Explainer; declining an unknown Request reaches the decision itself and conflicts. */
async function appApproval(running: TestService, credential: string, origin?: string) {
  const id = await publish(running, credential);
  const send = (command: object) => publicLink(running, id, credential, command, origin);
  const preview = await send({ action: "review", author: false });
  const reviewed = review.parse(await preview.clone().json());
  const approve = await send({ action: "approve", ...reviewed });
  const decline = await send({
    action: "decline",
    requestId: crypto.randomUUID(),
    version: 1,
  });
  return { review: preview.status, approve: approve.status, decline: decline.status };
}
const ACCEPTED = { review: 200, approve: 200, decline: 409 };

it("refuses public approval from a CLI session and from every JWT it mints", async () => {
  const { running, github, web } = await setUp();
  const cli = await signInOnCli(running, github);

  expect({
    session: await approvalStatuses(running, web, cli),
    exchanged: await approvalStatuses(running, web, await exchange(running, cli)),
    attached: await approvalStatuses(running, web, await attached(running, cli)),
  }).toEqual({ session: REFUSED, exchanged: REFUSED, attached: REFUSED });
});

it("lets Web, Desktop, and mobile approve with their app session and with the JWTs it mints", async () => {
  const { running, web } = await setUp();
  const desktop = await signInOnDesktop(running, web);
  const mobile = await signInOnMobile(running, desktop);
  const apps = [
    { session: web, origin: running.webOrigin },
    { session: desktop, origin: DESKTOP_WEB_SURFACE_ORIGIN },
    { session: mobile, origin: MOBILE_ORIGIN },
  ];
  for (const { session, origin } of apps) {
    expect({
      origin,
      session: await appApproval(running, session, origin),
      exchanged: await appApproval(running, await exchange(running, session), origin),
      attached: await appApproval(running, await attached(running, session), origin),
    }).toEqual({ origin, session: ACCEPTED, exchanged: ACCEPTED, attached: ACCEPTED });
  }
});

it("refuses approval from a JWT without proven app provenance until the app exchanges again", async () => {
  const { running, web } = await setUp();
  const { credential_source: source, ...unmarked } = decodeJwt(await exchange(running, web));
  expect(source).toBe("app_session");
  const search = async (jwt: string) =>
    (await running.fetch("/v1/explainers/search?q=Plan", { headers: bearer(jwt) })).status;

  // Issued before the claim existed, or by a newer Service: held to what a personal access token's JWT may do.
  for (const claims of [unmarked, { ...unmarked, credential_source: "future" }]) {
    const jwt = await signWithTestKey(claims, "JWT");
    expect(await approvalStatuses(running, web, jwt)).toEqual(REFUSED);
    expect(await search(jwt)).toBe(403);
    expect((await environments(running, jwt)).status).toBe(200);
  }
  // Issued while the claim did not tell an app session from a CLI session: loses only approval.
  const ambiguous = await signWithTestKey({ ...unmarked, credential_source: "session" }, "JWT");
  expect(await approvalStatuses(running, web, ambiguous)).toEqual(REFUSED);
  expect(await search(ambiguous)).toBe(200);

  const expired = { ...unmarked, exp: Math.floor(Date.now() / 1000) - 60 };
  expect((await getSession(running, await signWithTestKey(expired, "JWT"))).status).toBe(401);
  expect(await appApproval(running, await exchange(running, web))).toEqual(ACCEPTED);
});

it("keeps what the CLI does with its session and with the JWT it mints", async () => {
  const { running, github } = await setUp();
  const cli = await signInOnCli(running, github);
  const jwt = await exchange(running, cli);

  for (const credential of [cli, jwt]) {
    const id = await publish(running, credential);
    const read = (path: string) =>
      running.fetch(`/v1/explainers${path}`, { headers: bearer(credential) });
    expect((await read("")).status).toBe(200);
    expect((await read(`/${id}/versions/1`)).status).toBe(200);
    expect((await read("/search?q=Plan")).status).toBe(200);
    expect((await environments(running, credential)).status).toBe(200);
    expect((await listTokens(running, credential)).status).toBe(200);
  }

  const session = z
    .object({ user: z.object({ id: z.string(), name: z.string(), email: z.string() }) })
    .parse(await (await getSession(running, cli)).json());
  const { id: accountId, name, email } = session.user;
  const computer = createEnvironment();
  const linkWith = async (sessionToken: string) =>
    (await link(running, { accountId, name, email, sessionToken }, computer)).status;
  // Linking a computer is session-only: it never accepted an Account JWT.
  expect(await linkWith(jwt)).toBe(403);
  expect(await linkWith(cli)).toBe(200);
});
