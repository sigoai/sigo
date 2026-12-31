import {
  CAPSULE_RADIUS,
  FONT_SANS,
  tokenLiteral,
  WEB_RADIUS,
  WEB_TYPE_RAMP,
} from "@sigo/design-tokens";
import { sql } from "drizzle-orm";

import {
  accountProviderSchema,
  describeSignInConflict,
  DESKTOP_DOWNLOAD_URL,
  type DesktopSignInAccount,
  desktopSignInApprovalSchema,
  type DesktopSignInState,
  readSignInConflict,
} from "../contract.ts";
import { publicEmail } from "./account-profiles.ts";
import type { AccountsDatabase, AccountServiceConfig, AuthRuntime } from "./auth.ts";
import { startSignIn } from "./sign-in-handoff.ts";
import { enabledDesktopProviders, escapeHtml, PROVIDER_LABEL } from "./sign-in-provider-page.ts";

const COLORS = [
  "accent",
  "fg",
  "fg-muted",
  "fg-on-accent",
  "fill-faint",
  "fill-regular",
  "line",
  "surface-card",
  "surface-ground",
] as const;

const palette = (mode: "web-light" | "web-dark") =>
  COLORS.map((name) => `--${name}:${tokenLiteral(name, mode)};`).join("");

const STYLES = `
:root{color-scheme:light dark;${palette("web-light")}}
@media(prefers-color-scheme:dark){:root{${palette("web-dark")}}}
*{box-sizing:border-box}
body{margin:0;background:var(--surface-ground);color:var(--fg);font:${WEB_TYPE_RAMP["body-lg"].size}px/${WEB_TYPE_RAMP["body-lg"].lineHeight}px ${FONT_SANS}}
header{min-height:3.5rem;display:flex;align-items:center;padding:0 1.5rem;font-weight:600}
main{margin:clamp(1rem,10vh,5.5rem) auto 1.5rem;width:min(calc(100% - 2rem),25rem);padding:2rem 1.75rem 1.75rem;border:1px solid var(--line);border-radius:${WEB_RADIUS.panel}px;background:var(--surface-card);text-align:center;overflow-wrap:anywhere}
h1{margin:0 0 .75rem;font-size:${WEB_TYPE_RAMP.headline.size}px;line-height:${WEB_TYPE_RAMP.headline.lineHeight}px;font-weight:600;letter-spacing:-.01em}
p{margin:0 0 1.25rem;color:var(--fg-muted)}
p:last-child{margin-bottom:0}
.actions{display:grid;gap:.5rem}
.account{border:1px solid var(--line);border-radius:${WEB_RADIUS.card}px;background:var(--fill-faint);padding:.75rem;text-align:left}
.account strong{color:var(--fg);display:block}
.action{display:block;width:100%;min-height:2.5rem;padding:.5rem .75rem;border:0;border-radius:${CAPSULE_RADIUS};background:var(--fill-regular);color:var(--fg);font:inherit;font-weight:500;text-decoration:none;cursor:pointer}
.primary{background:var(--accent);color:var(--fg-on-accent)}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
`;

function page(title: string, content: string, status = 200, refresh = false) {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
${refresh ? '<meta http-equiv="refresh" content="2">' : ""}
<title>${title}</title><style>${STYLES}</style></head>
<body><header>Sigo</header><main><h1>${title}</h1>${content}</main></body></html>`,
    {
      status,
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy":
          "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
        "Referrer-Policy": "same-origin",
        "X-Content-Type-Options": "nosniff",
      },
    },
  );
}

export function desktopUpdateRequired(request: Request): Response {
  if (request.method !== "GET") return new Response(null, { status: 405 });
  return page(
    "Update Sigo Desktop",
    `<p>This Service requires a newer version of Sigo Desktop. Install the update, then sign in again from Settings.</p>
<a class="action primary" href="${DESKTOP_DOWNLOAD_URL}">Download Sigo Desktop</a>`,
    426,
  );
}

export function cliUpdateRequired(request: Request): Response {
  if (request.method !== "GET") return new Response(null, { status: 405 });
  return page(
    "Update the Sigo CLI",
    `<p>Return to your terminal and press Ctrl+C to stop the waiting sign-in. Install the latest Sigo CLI, then try signing in again.</p>
<a class="action primary" href="${DESKTOP_DOWNLOAD_URL}">Download the Sigo CLI</a>`,
    426,
  );
}

export function standaloneOAuthFailure(): Response {
  return page(
    "Sign-in did not complete",
    "<p>Return to the app where you started sign-in and try again. If the problem continues, contact the Service administrator.</p>",
    503,
  );
}

/** Where the browser of a phone stops when sign-in fails: the app offers the other ways. */
export function appSignInFailure(params: URLSearchParams): Response {
  const conflict = readSignInConflict(params);
  return page(
    "Sign-in did not complete",
    `<p>${conflict ? describeSignInConflict(conflict) : "Try again."} Close this page to return to Sigo.</p>`,
  );
}

export function desktopSignInStatusPage(
  state: Exclude<DesktopSignInState, "waiting">,
  status = 200,
): Response {
  switch (state) {
    case "approved":
      return page(
        "Finishing Desktop sign-in",
        "<p>Sigo Desktop is finishing sign-in. You can close this tab.</p>",
        200,
        true,
      );
    case "complete":
      return page("Connected to Sigo", "<p>Sigo Desktop is signed in. You can close this tab.</p>");
    case "canceled":
      return page("Desktop sign-in was canceled", "<p>Start a new sign-in from Sigo Desktop.</p>");
    case "expired":
      return page(
        "Desktop sign-in expired",
        "<p>Start a new sign-in from Sigo Desktop.</p>",
        status,
      );
  }
}

async function browserAccountId(auth: AuthRuntime, request: Request) {
  const cookie = request.headers.get("Cookie");
  if (!cookie) return;
  const account = await auth.authenticate(new Headers({ Cookie: cookie }));
  if (account?.credentialClass === "session" && account.appSession) return account.accountId;
}

interface BrowserRequest {
  path: string;
  state: DesktopSignInState;
  computer: string | null;
}

export async function desktopSignInBrowser(
  db: AccountsDatabase,
  config: AccountServiceConfig,
  auth: () => Promise<AuthRuntime>,
  request: Request,
  flow: BrowserRequest,
  provider: string | undefined,
  approve: (accountId: string) => Promise<boolean>,
): Promise<Response> {
  if (request.method !== "GET" && (request.method !== "POST" || provider !== undefined)) {
    return new Response(null, { status: 405 });
  }
  if (request.method === "POST" && request.headers.get("Origin") !== config.serviceOrigin) {
    return new Response(null, { status: 403 });
  }
  const { path, state, computer } = flow;
  if (state !== "waiting") return desktopSignInStatusPage(state);
  const url = new URL(request.url);
  const providers = enabledDesktopProviders(config);
  if (provider !== undefined) {
    const selected = accountProviderSchema.safeParse(provider);
    if (!selected.success || !providers.includes(selected.data)) {
      return page(
        "Sign-in provider unavailable",
        `<p><a class="action" href="${path}">Choose a provider</a></p>`,
        404,
      );
    }
    const started = await startSignIn(await auth(), request, selected.data, path);
    if (started.status === 302) return started;
    return page(
      "Sign-in did not complete",
      `<p><a class="action" href="${path}?choose=1">Try again</a></p>`,
      started.status,
    );
  }

  const oauthFailed = url.searchParams.has("error");
  const conflict = readSignInConflict(url.searchParams);
  const choose = request.method === "GET" && (url.searchParams.has("choose") || oauthFailed);
  const accountId = choose ? undefined : await browserAccountId(await auth(), request);
  if (request.method === "POST") {
    const mediaType = request.headers.get("Content-Type")?.split(";", 1)[0];
    if (mediaType !== "application/x-www-form-urlencoded") {
      return new Response(null, { status: 415 });
    }
    const body = await request.text();
    const approval = desktopSignInApprovalSchema.safeParse(
      body.length <= 1024 ? { accountId: new URLSearchParams(body).get("accountId") } : undefined,
    );
    if (!approval.success || !accountId || approval.data.accountId !== accountId) {
      return page(
        "Confirm your account again",
        `<p><a class="action" href="${path}">Review sign-in</a></p>`,
        409,
      );
    }
    if (!(await approve(accountId))) {
      return page(
        "Couldn't approve Desktop sign-in",
        `<p>Check the request in Sigo Desktop, or start a new sign-in there.</p><a class="action" href="${path}">Review sign-in</a>`,
        409,
      );
    }
    return new Response(null, {
      status: 303,
      headers: { Location: path, "Cache-Control": "no-store" },
    });
  }

  const account = accountId
    ? await db.get<Pick<DesktopSignInAccount, "name" | "email">>(sql`
        SELECT name, email FROM accounts WHERE id = ${accountId} AND deleting = 0
      `)
    : undefined;
  const title = computer
    ? `Sign in to Sigo Desktop on ${escapeHtml(computer)}`
    : "Sign in to Sigo Desktop";
  if (account && accountId) {
    const name = escapeHtml(account.name);
    return page(
      title,
      `<p>Confirm the account you want to use in Sigo Desktop.</p>
<p class="account"><strong>${name}</strong>${escapeHtml(publicEmail(account.email))}</p>
<div class="actions"><form method="post" action="${path}">
<input type="hidden" name="accountId" value="${escapeHtml(accountId)}">
<button class="action primary" type="submit">Continue as ${name}</button>
</form><a class="action" href="${path}?choose=1">Use another account</a></div>`,
    );
  }
  if (!providers.length) {
    return page(
      title,
      "<p>Ask the Service administrator to configure a sign-in provider, then try again.</p>",
      503,
    );
  }
  const links = providers
    .map(
      (item, index) =>
        `<a class="action${index === 0 ? " primary" : ""}" href="${path}/${item}">Continue with ${PROVIDER_LABEL[item]}</a>`,
    )
    .join("");
  return page(
    title,
    `${oauthFailed ? `<p role="alert">${conflict ? describeSignInConflict(conflict) : "Sign-in did not complete. Choose a provider to try again."}</p>` : "<p>Choose a provider to verify your account.</p>"}
<div class="actions">${links}</div>`,
  );
}
