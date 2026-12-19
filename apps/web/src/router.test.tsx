import type { AccountSession } from "@sigo/accounts/contract";
import { accountQueryKeys } from "@sigo/accounts/headless";
import { createTestQueryClient } from "@sigo/state/testing";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { createAppRouter, detectRouterContext, type RouterContext } from "./router.tsx";

// Router factory: inject mock router context (shell, QueryClient with pre-seeded session) and navigate with memory history without launching a browser.
// Assert only externally observable results: final URL, search params, and accessible names on the page.

const SERVICE = "https://relay.example.com";

const ADA: AccountSession = {
  user: { id: "u1", name: "Ada", email: "ada@example.com" },
  session: { expiresAt: new Date("2030-01-01T00:00:00Z") },
};

/** Pre-seed Account session (null = unauthenticated) and page data so route guards and loaders read directly from cache without making network requests. */
function seededClient(account: AccountSession | null) {
  const client = createTestQueryClient();
  client.setQueryData(accountQueryKeys.session(SERVICE), account);
  client.setQueryData(accountQueryKeys.environments(SERVICE), { quota: 3, environments: [] });
  return client;
}

function renderAt(path: string, queryClient = createTestQueryClient()) {
  const history = createMemoryHistory({ initialEntries: [path] });
  const router = createAppRouter({ queryClient }, history);
  render(<RouterProvider router={router} />);
  return router;
}

function deviceHref(userCode: string) {
  return `/device?${new URLSearchParams({ service: SERVICE, user_code: userCode })}`;
}

beforeEach(() => {
  // Both guards and loaders read from pre-seeded cache; background requests inside pages (Service metadata, periodic refresh) always fail with no network access.
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("offline"))),
  );
  sessionStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("service validation", () => {
  test("missing service parameter instructs entering from a service link", async () => {
    const router = renderAt("/");
    expect(await screen.findByRole("heading", { name: "Open Sigo" })).toBeVisible();
    expect(router.state.location.pathname).toBe("/");
  });

  test("invalid service is dropped and falls back to missing service without a blank screen", async () => {
    const router = renderAt("/?service=javascript%3Aalert(1)");
    expect(await screen.findByRole("heading", { name: "Open Sigo" })).toBeVisible();
    expect(router.state.location.search).not.toHaveProperty("service");
  });

  test("service URL with a path is not a valid origin and is dropped", async () => {
    const router = renderAt(`/login?service=${encodeURIComponent(`${SERVICE}/sigo`)}`);
    expect(await screen.findByRole("heading", { name: "Open Sigo" })).toBeVisible();
    expect(router.state.location.search).not.toHaveProperty("service");
  });

  test("valid service is preserved across in-app links", async () => {
    const queryClient = seededClient(ADA);
    queryClient.setQueryData(accountQueryKeys.review(SERVICE, "ABCD2345"), { status: "approved" });
    renderAt(deviceHref("ABCD2345"), queryClient);
    expect(await screen.findByRole("heading", { name: "Device code already used" })).toBeVisible();
    const home = new URL(
      screen.getByRole("link", { name: "View my computers" }).getAttribute("href") ?? "",
      "http://web.test",
    );
    expect(home.pathname).toBe("/");
    expect(home.searchParams.get("service")).toBe(SERVICE);
  });
});

describe("auth guards", () => {
  test("unauthenticated access to My computers redirects to sign-in without redirect param", async () => {
    const router = renderAt(`/?service=${encodeURIComponent(SERVICE)}`, seededClient(null));
    expect(await screen.findByRole("heading", { name: "Sign in to Sigo" })).toBeVisible();
    expect(router.state.location.pathname).toBe("/login");
    expect(router.state.location.search).toEqual({ service: SERVICE });
  });

  test("unauthenticated access to protected route redirects to sign-in with redirect param", async () => {
    const router = renderAt(deviceHref("ABCD2345"), seededClient(null));
    expect(await screen.findByRole("heading", { name: "Sign in to Sigo" })).toBeVisible();
    expect(router.state.location.pathname).toBe("/login");
    expect(router.state.location.search).toEqual({
      service: SERVICE,
      redirect: deviceHref("ABCD2345"),
    });
  });

  test("authenticated access to sign-in returns to redirect target", async () => {
    const queryClient = seededClient(ADA);
    queryClient.setQueryData(accountQueryKeys.review(SERVICE, "ABCD2345"), { status: "pending" });
    const login = `/login?${new URLSearchParams({ service: SERVICE, redirect: deviceHref("ABCD2345") })}`;
    const router = renderAt(login, queryClient);
    expect(
      await screen.findByRole("heading", { name: "Confirm sign-in for this computer" }),
    ).toBeVisible();
    expect(router.state.location.pathname).toBe("/device");
    expect(router.state.location.search).toEqual({ service: SERVICE, user_code: "ABCD2345" });
  });

  test("external redirect is dropped and returns to My computers", async () => {
    const login = `/login?${new URLSearchParams({ service: SERVICE, redirect: "//evil.example.com/" })}`;
    const router = renderAt(login, seededClient(ADA));
    expect(await screen.findByRole("heading", { name: "My computers" })).toBeVisible();
    expect(router.state.location.pathname).toBe("/");
    expect(router.state.location.search).toEqual({ service: SERVICE });
  });

  test("redirect to another service is dropped and stays on current My computers", async () => {
    const other = `/device?${new URLSearchParams({ service: "https://other.example.com", user_code: "ABCD2345" })}`;
    const login = `/login?${new URLSearchParams({ service: SERVICE, redirect: other })}`;
    const router = renderAt(login, seededClient(ADA));
    expect(await screen.findByRole("heading", { name: "My computers" })).toBeVisible();
    expect(router.state.location.pathname).toBe("/");
    expect(router.state.location.search).toEqual({ service: SERVICE });
  });

  test("expired session clears cache and redirects to sign-in with redirect param", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response(null, { status: 401 }))),
    );
    const queryClient = seededClient(ADA);
    queryClient.removeQueries({ queryKey: accountQueryKeys.environments(SERVICE) });
    const router = renderAt(deviceHref("ABCD2345"), queryClient);
    expect(await screen.findByRole("heading", { name: "Sign in to Sigo" })).toBeVisible();
    expect(router.state.location.pathname).toBe("/login");
    expect(router.state.location.search).toEqual({
      service: SERVICE,
      redirect: deviceHref("ABCD2345"),
    });
    expect(queryClient.getQueryData(accountQueryKeys.session(SERVICE))).toBeNull();
  });

  test("preloading device confirmation does not fetch the device code", async () => {
    const queryClient = seededClient(ADA);
    const router = renderAt(`/?service=${encodeURIComponent(SERVICE)}`, queryClient);
    expect(await screen.findByRole("heading", { name: "My computers" })).toBeVisible();
    await router.preloadRoute({
      to: "/device",
      search: { service: SERVICE, user_code: "ABCD2345" },
    });
    expect(queryClient.getQueryState(accountQueryKeys.review(SERVICE, "ABCD2345"))).toBeUndefined();
    expect(vi.mocked(fetch).mock.calls.map(([input]) => String(input))).not.toContainEqual(
      expect.stringContaining("/api/auth/device"),
    );
  });

  test("OAuth failure hash redirects to sign-in with retry notice and clears hash", async () => {
    const router = renderAt(
      `/?service=${encodeURIComponent(SERVICE)}#error=sign_in_failed`,
      seededClient(null),
    );
    expect(await screen.findByText("Sign-in did not complete. Please try again.")).toBeVisible();
    expect(router.state.location.pathname).toBe("/login");
    expect(router.state.location.hash).toBe("");
    expect(router.state.location.search).toEqual({ service: SERVICE });
  });

  test("malformed device code in URL shows expired device code state", async () => {
    const router = renderAt(deviceHref("ABC-12"), seededClient(ADA));
    expect(await screen.findByRole("heading", { name: "Device code expired" })).toBeVisible();
    expect(router.state.location.search).toEqual({ service: SERVICE });
  });

  test("desktop sign-in params keep /login open with Continue as when Web is signed in and offer only desktop providers after Use another account", async () => {
    const queryClient = seededClient(ADA);
    queryClient.setQueryData(["service-metadata", SERVICE], {
      ok: true,
      metadata: {
        service: "sigo",
        version: 2,
        providers: ["github", "google", "apple"],
        jwks: `${SERVICE}/api/auth/jwks`,
        web: "http://web.test",
        relay: SERVICE,
      },
    });
    const params = new URLSearchParams({
      service: SERVICE,
      desktop_state: "state_12345678",
      code_challenge: "challenge_12345678",
      computer: "MacBook Pro",
    });
    const router = renderAt(`/login?${params}`, queryClient);
    expect(
      await screen.findByRole("heading", { name: "Sign in to Sigo Desktop on MacBook Pro" }),
    ).toBeVisible();
    expect(router.state.location.pathname).toBe("/login");
    expect(screen.getByRole("button", { name: "Continue as Ada" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Use another account" }));
    expect(screen.getByRole("button", { name: "Continue with GitHub" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Continue with Google" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Continue with Apple" })).toBeNull();
  });
});

async function loadAt(path: string, context: RouterContext) {
  const history = createMemoryHistory({ initialEntries: [path] });
  const router = createAppRouter(context, history);
  await router.load();
  const leaf = router.state.matches.at(-1);
  return {
    ...router.state.location,
    validated: leaf?.search,
  };
}

const OTHER = "0a9b8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";

describe("retired browser workbench routes and unknown paths", () => {
  test("unknown path shows Page not found with Back to home preserving service", async () => {
    const router = renderAt(
      `/nope/deeper?service=${encodeURIComponent(SERVICE)}`,
      seededClient(ADA),
    );
    expect(await screen.findByRole("heading", { name: "Page not found" })).toBeVisible();
    const home = new URL(
      screen.getByRole("link", { name: "Back to home" }).getAttribute("href") ?? "",
      "http://web.test",
    );
    expect(home.pathname).toBe("/");
    expect(home.searchParams.get("service")).toBe(SERVICE);
    expect(router.state.location.pathname).toBe("/nope/deeper");
  });

  test("retired computer workbench and terminal URLs show Page not found", async () => {
    renderAt(`/computers/${OTHER}?service=${encodeURIComponent(SERVICE)}`, seededClient(ADA));
    expect(await screen.findByRole("heading", { name: "Page not found" })).toBeVisible();
  });

  test("retired terminal bookmark URL shows Page not found", async () => {
    renderAt(
      `/computers/${OTHER}/terminals/c1/t7?service=${encodeURIComponent(SERVICE)}`,
      seededClient(ADA),
    );
    expect(await screen.findByRole("heading", { name: "Page not found" })).toBeVisible();
  });

  test("unauthenticated Bot route redirects to sign-in with return URL", async () => {
    const path = `/computers/${OTHER}/bots/bot-1?${new URLSearchParams({ service: SERVICE })}`;
    const location = await loadAt(path, { queryClient: seededClient(null) });
    expect(location.pathname).toBe("/login");
    const back = new URL(String(location.search.redirect), "http://web.test");
    expect(back.pathname).toBe(`/computers/${OTHER}/bots/bot-1`);
    expect(back.searchParams.get("service")).toBe(SERVICE);
  });

  test("invalid settings search param is dropped cleanly", async () => {
    const valid = await loadAt(`/?service=${encodeURIComponent(SERVICE)}&settings=appearance`, {
      queryClient: seededClient(ADA),
    });
    expect(valid.validated).toEqual({ service: SERVICE, settings: "appearance" });
    const invalid = await loadAt(`/?service=${encodeURIComponent(SERVICE)}&settings=nope`, {
      queryClient: seededClient(ADA),
    });
    expect(invalid.validated).toEqual({ service: SERVICE });
  });
});

describe("host detection (ADR-0087)", () => {
  test("browser Web has no desktopHost", () => {
    const context = detectRouterContext(createTestQueryClient());
    expect(context.desktopHost).toBeUndefined();
  });
});
