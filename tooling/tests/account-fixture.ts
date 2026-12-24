import { fileURLToPath } from "node:url";

import { expect, type Page } from "@playwright/test";
import { Miniflare } from "miniflare";

import { fakeGitHub, GITHUB_AUTHORIZE_URL } from "../../apps/server/test/fake-github.ts";
import {
  startService,
  waitForWorkerOrigin,
  type TestService,
} from "../../apps/server/test/service.ts";
import { relayPort } from "./relay-port.ts";
import { webAssetConfig } from "./web-assets-config.ts";

// Browser fixture for account routes: standalone hosted Web site + local API and Relay Workers (the official two-origin
// Service, ADR-0040), with a fake GitHub instead of real OAuth.

/**
 * Simulate the user clicking "Authorize" or "Cancel" on GitHub's consent page. Playwright does not intercept
 * subsequent requests in a redirect chain, so this intercepts the Service's sign-in entrypoint, captures its
 * response (including the OAuth state cookie), and rewrites the GitHub redirect directly to the callback.
 */
export async function routeGitHub(
  page: Page,
  github: ReturnType<typeof fakeGitHub>,
  approve = true,
) {
  // Local workbench sign-in carries `?origin=`; Desktop and CLI sign-in use platform-specific routes.
  const entry =
    /\/v1\/(?:web\/sign-in|desktop\/sign-in-requests\/[A-Za-z0-9_-]{43}\/browser|cli\/sign-in-requests\/browser)\/github(?:\?.*)?$/;
  await page.route(entry, async (route) => {
    const response = await route.fetch({ maxRedirects: 0 });
    const authorize = new URL(response.headers()["location"] ?? "");
    expect(authorize.origin + authorize.pathname).toBe(GITHUB_AUTHORIZE_URL);
    const callback = new URL(authorize.searchParams.get("redirect_uri") ?? "");
    expect(callback.href).toBe(new URL("/api/auth/callback/github", route.request().url()).href);
    callback.searchParams.set("state", authorize.searchParams.get("state") ?? "");
    if (approve) callback.searchParams.set("code", github.authorize());
    else callback.searchParams.set("error", "access_denied");
    if (page.context().browser()?.browserType().name() === "webkit") {
      // WebKit rejects synthesized HTTP redirects. Preserve the Service cookies while navigating from its origin.
      await route.fulfill({
        response,
        status: 200,
        contentType: "text/html",
        body: `<script>location.replace(${JSON.stringify(callback.href).replaceAll("<", "\\u003c")})</script>`,
      });
      return;
    }
    await route.fulfill({ response, headers: { ...response.headers(), location: callback.href } });
  });
  // Fallback: treat any real request to GitHub as a test bug.
  await page.route("https://github.com/**", (route) => route.abort());
}

/**
 * Start a Service on free ports on 127.0.0.1: the API on `address` and Relay on its own port, advertised as `relay` in
 * discovery. `declaredOrigin` simulates configuring SIGO_SERVICE_ORIGIN to a different address.
 */
export async function startLocalService(options: {
  selfHosted?: boolean;
  webOrigin?: string;
  github?: ReturnType<typeof fakeGitHub>;
  bindings?: Record<string, string>;
  persistRoot?: string;
  declaredOrigin?: string;
  email?: "recording";
  rejectStandbyRegistration?: boolean;
  restoreRetiredHost?: boolean;
  rejectStandbyCommit?: boolean;
  bulkTasksHost?: boolean;
}): Promise<{ service: TestService; address: URL }> {
  const port = await relayPort();
  const address = new URL(`http://127.0.0.1:${port}`);
  const service = await startService({
    origin: options.declaredOrigin ?? address.origin,
    port,
    ...(options.selfHosted ? { selfHosted: true } : { relayPort: await relayPort() }),
    webOrigin: options.webOrigin ?? null,
    ...(options.github && { outbound: options.github.outbound }),
    ...(options.bindings && { bindings: options.bindings }),
    ...(options.persistRoot && { persistRoot: options.persistRoot }),
    ...(options.email && { email: options.email }),
    ...(options.rejectStandbyRegistration && { rejectStandbyRegistration: true }),
    ...(options.restoreRetiredHost && { restoreRetiredHost: true }),
    ...(options.rejectStandbyCommit && { rejectStandbyCommit: true }),
    ...(options.bulkTasksHost && { bulkTasksHost: options.bulkTasksHost }),
  });
  return { service, address };
}

/** Start a combined Worker with or without an independent Web site. */
export async function startLocalSelfHost(options: {
  github: ReturnType<typeof fakeGitHub>;
  webOrigin?: string;
}): Promise<TestService> {
  const { service } = await startLocalService({
    ...options,
    selfHosted: true,
    bindings: { GOOGLE_CLIENT_ID: "", GOOGLE_CLIENT_SECRET: "" },
  });
  return service;
}

export interface AccountSite {
  service: TestService;
  /** Static hosted Web origin. */
  webOrigin: string;
  /** Web entry ("My computers", or sign-in when unauthenticated): `${Web}/?service=<service origin>`. */
  entry: string;
  dispose(): Promise<void>;
}

/** Serves a Web build. With `https` it has a certificate of its own, which the browser must be told to accept. */
export function startAccountWebHost({ build = "dist", https = false } = {}) {
  const host = new Miniflare({
    modules: true,
    script: "export default { fetch(request, env) { return env.ASSETS.fetch(request); } };",
    assets: {
      directory: fileURLToPath(new URL(`../../apps/web/${build}`, import.meta.url)),
      binding: "ASSETS",
      assetConfig: webAssetConfig(),
    },
    host: "127.0.0.1",
    https,
  });
  const lifetime = new AbortController();
  return {
    ready: waitForWorkerOrigin(
      host,
      AbortSignal.any([lifetime.signal, AbortSignal.timeout(30_000)]),
    ),
    dispose() {
      lifetime.abort();
      return host.dispose();
    },
  };
}

export async function startAccountSite(
  options: {
    github?: ReturnType<typeof fakeGitHub>;
    bindings?: Record<string, string>;
    persistRoot?: string;
    email?: "recording";
    rejectStandbyRegistration?: boolean;
    restoreRetiredHost?: boolean;
  } = {},
): Promise<AccountSite> {
  const webHost = startAccountWebHost();
  try {
    const webOrigin = await webHost.ready;
    const { service } = await startLocalService({ webOrigin, ...options });
    const entry = new URL("/", webOrigin);
    entry.searchParams.set("service", service.origin.origin);
    return {
      service,
      webOrigin,
      entry: entry.href,
      async dispose() {
        try {
          await service.dispose();
        } finally {
          await webHost.dispose();
        }
      },
    };
  } catch (error) {
    await webHost.dispose();
    throw error;
  }
}

/** Open pages signed into the given account session by seeding the Bearer token into localStorage (same key as Web sign-in). */
export async function signInAs(page: Page, service: TestService, sessionToken: string) {
  await page.addInitScript(([key, token]) => localStorage.setItem(key, token), [
    `sigo-account:${service.origin.origin}`,
    sessionToken,
  ] as const);
}
