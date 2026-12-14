import type { AccountSession } from "@sigo/accounts/contract";
import { accountQueryKeys } from "@sigo/accounts/headless";
import { ENVIRONMENT_STREAM_PATH } from "@sigo/environment/contract";
import { queryKeys, remoteEnvironmentKey } from "@sigo/state/react";
import { createTestQueryClient } from "@sigo/state/testing";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { DesktopWorkbench } from "./features/desktop/desktop-workbench.ts";
import { LocalOwnerRequired } from "./features/environment/channel-port.ts";
import * as channelWorker from "./features/environment/channel-worker-bridge.ts";
import { resetEnvironmentProjectionStores } from "./features/environment/environment-projection.ts";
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

/** Run only route guards and search validation without rendering the page (workbench pages connect to a Computer): returns the final URL after redirects and validated search params. */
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

const LOCAL = "6f1c2b0a-5d3e-4f7a-9b8c-1d2e3f4a5b6c";
const OTHER = "0a9b8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";

function desktopContext(localEnvironmentId: string | undefined = LOCAL): RouterContext {
  // Guards read only the validated local Environment id from router context without calling the bridge.
  const desktop = { titleBar: "native" } as unknown as DesktopWorkbench;
  return {
    host: desktop,
    local: { environmentId: localEnvironmentId },
    queryClient: createTestQueryClient(),
  };
}

describe("环境工作台路由", () => {
  test("桌面打开根路径进本机自己的环境工作台，不设 local 特例段", async () => {
    const location = await loadAt("/", desktopContext());
    expect(location.pathname).toBe(`/computers/${LOCAL}`);
  });

  test("桌面另一台电脑与本机是同一种地址结构", async () => {
    const location = await loadAt(`/computers/${OTHER}?core=c1&space=s1`, desktopContext());
    expect(location.pathname).toBe(`/computers/${OTHER}`);
    expect(location.search).toEqual({ core: "c1", space: "s1" });
  });

  test("非法的环境 id 回到根路径（桌面再到本机）", async () => {
    const location = await loadAt("/computers/not-a-computer", desktopContext());
    expect(location.pathname).toBe(`/computers/${LOCAL}`);
  });

  test("search 里全数字的 id 按字符串保留", async () => {
    const location = await loadAt(`/computers/${LOCAL}?core=42&space=7`, desktopContext());
    expect(location.validated).toEqual({ core: "42", space: "7" });
  });

  test("浏览器未登录打开环境工作台，去登录页并带上原地址", async () => {
    const path = `/computers/${OTHER}?${new URLSearchParams({ service: SERVICE, core: "c1", space: "s1" })}`;
    const location = await loadAt(path, { queryClient: seededClient(null) });
    expect(location.pathname).toBe("/login");
    const back = new URL(String(location.search.redirect), "http://web.test");
    expect(back.pathname).toBe(`/computers/${OTHER}`);
    expect(Object.fromEntries(back.searchParams)).toEqual({
      service: SERVICE,
      core: "c1",
      space: "s1",
    });
  });

  test("matches the legacy terminal link before the mounted workbench consumes it", async () => {
    const history = createMemoryHistory({
      initialEntries: [`/computers/${LOCAL}/terminals/c1/t7`],
    });
    const router = createAppRouter(desktopContext(), history);
    await router.load();
    expect(router.state.location.pathname).toBe(`/computers/${LOCAL}/terminals/c1/t7`);
    expect(
      router.matchRoute({
        to: "/computers/$environmentId/terminals/$coreId/$terminalId",
        params: { environmentId: LOCAL, coreId: "c1", terminalId: "t7" },
      }),
    ).toEqual({ environmentId: LOCAL, coreId: "c1", terminalId: "t7" });
  });

  test("a malformed legacy terminal link offers canonical workbench recovery", async () => {
    // Seed the authorized Computer so the router can render the invalid-parameter boundary.
    const queryClient = seededClient(ADA);
    queryClient.setQueryData(
      queryKeys.environment(
        remoteEnvironmentKey({ origin: SERVICE, environmentId: OTHER }),
        "terminals",
      ),
      {
        kind: "directory",
        directory: {
          environmentId: OTHER,
          name: "Tokyo",
          cores: [{ coreId: "c1", name: "", terminals: [] }],
        },
      },
    );
    renderAt(
      `/computers/${OTHER}/terminals/c1/${"t".repeat(300)}?service=${encodeURIComponent(SERVICE)}`,
      queryClient,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("Terminal link is no longer valid");
    const recovery = screen.getByRole<HTMLAnchorElement>("link", { name: "Back to workbench" });
    expect(recovery).toBeVisible();
    const href = new URL(recovery.href);
    expect(href.pathname).toBe(`/computers/${OTHER}`);
    expect(href.searchParams.get("service")).toBe(SERVICE);
  });

  test("浏览器未登录打开终端地址，去登录页并带上原地址", async () => {
    const path = `/computers/${OTHER}/terminals/c1/t7?service=${encodeURIComponent(SERVICE)}`;
    const location = await loadAt(path, { queryClient: seededClient(null) });
    expect(location.pathname).toBe("/login");
    const back = new URL(String(location.search.redirect), "http://web.test");
    expect(back.pathname).toBe(`/computers/${OTHER}/terminals/c1/t7`);
    expect(Object.fromEntries(back.searchParams)).toEqual({ service: SERVICE });
  });

  test("浏览器打开非法的环境 id 回「我的电脑」，服务保留", async () => {
    const location = await loadAt(
      `/computers/not-a-computer?service=${encodeURIComponent(SERVICE)}`,
      { queryClient: seededClient(ADA) },
    );
    expect(location.pathname).toBe("/");
    expect(location.search).toEqual({ service: SERVICE });
  });
});

describe("设置弹窗", () => {
  const withService = (path: string, extra: Record<string, string> = {}) =>
    `${path}?${new URLSearchParams({ service: SERVICE, ...extra })}`;

  /** Pre-seed this Computer's directory so the workbench renders immediately without waiting to connect. */
  function seededWorkbench() {
    const queryClient = seededClient(ADA);
    queryClient.setQueryData(
      queryKeys.environment(
        remoteEnvironmentKey({ origin: SERVICE, environmentId: OTHER }),
        "terminals",
      ),
      {
        kind: "directory",
        directory: { environmentId: OTHER, name: "Tokyo", cores: [] },
      },
    );
    return queryClient;
  }

  test("桌面没有登录页和设备码确认页，都转到本机工作台并打开「账号与设备」", async () => {
    for (const path of ["/login", "/device?user_code=ABCD2345"]) {
      const location = await loadAt(path, desktopContext());
      expect(location.pathname).toBe(`/computers/${LOCAL}`);
      expect(location.search).toEqual({ settings: "account" });
    }
  });

  test("本机根路径带着 settings 进本机工作台：/?settings=… 是打开本机设置的稳定地址", async () => {
    const location = await loadAt("/?settings=general", desktopContext());
    expect(location.pathname).toBe(`/computers/${LOCAL}`);
    expect(location.search).toEqual({ settings: "general" });
  });

  test("浏览器打开「账号与设备」先要登录（本机浏览器打开本机也一样），登录后回到这个分区", async () => {
    const location = await loadAt(withService(`/computers/${LOCAL}`, { settings: "account" }), {
      local: { environmentId: LOCAL },
      queryClient: seededClient(null),
    });
    expect(location.pathname).toBe("/login");
    const back = new URL(String(location.search.redirect), "http://web.test");
    expect(back.pathname).toBe(`/computers/${LOCAL}`);
    expect(back.searchParams.get("settings")).toBe("account");
    // Other sections do not require sign-in.
    const appearance = await loadAt(
      withService(`/computers/${LOCAL}`, { settings: "appearance" }),
      {
        local: { environmentId: LOCAL },
        queryClient: seededClient(null),
      },
    );
    expect(appearance.pathname).toBe(`/computers/${LOCAL}`);
  });

  test("地址里的 settings 校验分区，非法值丢掉", async () => {
    const valid = await loadAt(`/computers/${LOCAL}?settings=appearance`, desktopContext());
    expect(valid.validated).toEqual({ settings: "appearance" });
    const invalid = await loadAt(`/computers/${LOCAL}?settings=nope&core=c1`, desktopContext());
    expect(invalid.validated).toEqual({ core: "c1" });
  });

  test("settings overlay switches sections via settings param and closes back to original URL", async () => {
    const router = renderAt(
      withService(`/computers/${OTHER}`, { settings: "appearance" }),
      seededWorkbench(),
    );
    const dialog = () => screen.getByRole("dialog", { name: "Settings" });
    expect(await screen.findByRole("heading", { name: "Appearance" })).toBeVisible();
    const nav = within(dialog()).getByRole("navigation", { name: "Settings" });
    // Hosted Web has no General section.
    expect(within(nav).queryByRole("link", { name: "General" })).toBeNull();

    // Radix focus trap and user-event pointer simulation stall in jsdom; use fireEvent inside dialog.
    fireEvent.click(within(nav).getByRole("link", { name: "Ada Account" }));
    expect(await screen.findByRole("heading", { name: "Account and devices" })).toBeVisible();
    expect(router.state.location.pathname).toBe(`/computers/${OTHER}`);
    expect(router.state.location.search).toEqual({ service: SERVICE, settings: "account" });

    fireEvent.click(within(dialog()).getByRole("button", { name: "Close settings" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull());
    expect(router.state.location.pathname).toBe(`/computers/${OTHER}`);
    expect(router.state.location.search).toEqual({ service: SERVICE });
  });

  test("hosted Web opening General falls back to Appearance without a blank screen", async () => {
    renderAt(withService(`/computers/${OTHER}`, { settings: "general" }), seededWorkbench());
    expect(await screen.findByRole("heading", { name: "Appearance" })).toBeVisible();
    expect(screen.getByRole("dialog", { name: "Settings" })).toBeVisible();
  });
});

describe("unknown routes", () => {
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

  test("truncated terminal URL shows Page not found instead of partial workbench", async () => {
    renderAt(
      `/computers/${OTHER}/terminals/c1?service=${encodeURIComponent(SERVICE)}`,
      seededClient(ADA),
    );
    expect(await screen.findByRole("heading", { name: "Page not found" })).toBeVisible();
  });
});

describe("本机环境连接 × Host 两个维度（ADR-0014）", () => {
  /** Local browser: has a local Environment connection, no Host, and no Account session. */
  const localBrowser = (): RouterContext => ({
    local: { environmentId: LOCAL },
    queryClient: seededClient(null),
  });

  test("本机浏览器打开根路径进本机的工作台，不要求登录", async () => {
    const location = await loadAt("/", localBrowser());
    expect(location.pathname).toBe(`/computers/${LOCAL}`);
  });

  test("本机浏览器打开本机工作台与终端地址，不要求登录也不要求服务", async () => {
    expect((await loadAt(`/computers/${LOCAL}?core=c1`, localBrowser())).pathname).toBe(
      `/computers/${LOCAL}`,
    );
    expect((await loadAt(`/computers/${LOCAL}/terminals/c1/t7`, localBrowser())).pathname).toBe(
      `/computers/${LOCAL}/terminals/c1/t7`,
    );
  });

  test("本机浏览器打开别的电脑仍经账号：未登录去登录页", async () => {
    const path = `/computers/${OTHER}?${new URLSearchParams({ service: SERVICE })}`;
    expect((await loadAt(path, localBrowser())).pathname).toBe("/login");
  });

  test("本机浏览器的登录页留在原处（桌面才转到设置）", async () => {
    expect(
      (await loadAt(`/login?service=${encodeURIComponent(SERVICE)}`, localBrowser())).pathname,
    ).toBe("/login");
  });

  test("a missing Local owner session prompts the browser to reopen the workbench", async () => {
    const topic = vi.fn(() => {
      throw new LocalOwnerRequired();
    });
    const attached = vi.spyOn(channelWorker, "attachWebChannel").mockReturnValue({
      fetch: vi.fn(async () => {
        throw new Error("Unexpected fetch.");
      }),
      open: () => {
        throw new Error("Unexpected feature stream.");
      },
      topic,
      followInbox: () => () => {},
      approvalStatus: () => ({ state: { status: "offline" } }),
      cancelApproval: async () => {},
      probe() {},
      detach() {},
      retire() {},
    });
    const NodeRequest = Request;
    vi.stubGlobal(
      "Request",
      class extends NodeRequest {
        constructor(input: RequestInfo | URL, init?: RequestInit) {
          super(typeof input === "string" ? new URL(input, window.location.href) : input, init);
        }
      },
    );
    const history = createMemoryHistory({ initialEntries: [`/computers/${LOCAL}`] });
    try {
      render(<RouterProvider router={createAppRouter(localBrowser(), history)} />);
      expect(await screen.findByRole("heading", { name: "Reopen local workbench" })).toBeVisible();
      expect(topic).toHaveBeenCalledWith(
        { path: ENVIRONMENT_STREAM_PATH },
        expect.any(AbortSignal),
        undefined,
      );
      expect(attached).toHaveBeenCalledWith(
        expect.objectContaining({ type: "local", environmentId: LOCAL }),
        expect.any(Object),
        false,
      );
    } finally {
      attached.mockRestore();
      resetEnvironmentProjectionStores();
    }
  });
});

describe("识别两个维度（ADR-0014）", () => {
  function mark(environmentId: string) {
    const meta = document.createElement("meta");
    meta.name = "sigo-local-environment";
    meta.content = environmentId;
    document.head.append(meta);
    return meta;
  }
  afterEach(() => {
    document.head.querySelector('meta[name="sigo-local-environment"]')?.remove();
    delete window.desktopWorkbench;
  });

  test("本机环境连接只看页面上的本机环境标记，与 Host 无关", () => {
    mark(LOCAL);
    expect(detectRouterContext(createTestQueryClient()).local).toEqual({ environmentId: LOCAL });
    expect(detectRouterContext(createTestQueryClient()).host).toBeUndefined();

    const host = { titleBar: "native" } as unknown as DesktopWorkbench;
    window.desktopWorkbench = host;
    const desktop = detectRouterContext(createTestQueryClient());
    expect(desktop.local).toEqual({ environmentId: LOCAL });
    expect(desktop.host).toBe(host);
  });

  test("桌面壳没有本机环境标记时本机环境 id 缺失（守卫转错误态），不从 Host 读", () => {
    window.desktopWorkbench = {
      titleBar: "native",
      environmentId: LOCAL,
    } as unknown as DesktopWorkbench;
    expect(detectRouterContext(createTestQueryClient()).local).toEqual({
      environmentId: undefined,
    });
  });

  test("托管 Web：两个维度都没有", () => {
    const context = detectRouterContext(createTestQueryClient());
    expect(context.local).toBeUndefined();
    expect(context.host).toBeUndefined();
  });
});
