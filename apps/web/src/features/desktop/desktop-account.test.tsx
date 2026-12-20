import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import { DeskSettingsNav } from "../settings/settings-dialog.tsx";
import { WorkbenchContext, type Workbench } from "../workbench/workbench-context.ts";
import { DesktopSignIn } from "./desktop-account.tsx";
import type {
  DesktopAccountState,
  DesktopServiceResult,
  DesktopWorkbench,
} from "./desktop-workbench.ts";

function renderInDesktop(
  ui: React.ReactNode,
  options: {
    initialEntry?: string;
    accountState?: DesktopAccountState;
    signIn?: () => Promise<void>;
    openBrowserAgain?: () => Promise<void>;
    cancelSignIn?: () => Promise<void>;
    setService?: (address: string | null) => Promise<DesktopServiceResult>;
  } = {},
) {
  const queryClient = createTestQueryClient();
  const signIn = options.signIn ?? vi.fn(async () => undefined);
  const openBrowserAgain = options.openBrowserAgain ?? vi.fn(async () => undefined);
  const cancelSignIn = options.cancelSignIn ?? vi.fn(async () => undefined);
  const setService =
    options.setService ??
    vi.fn(async () => ({
      ok: true as const,
      server: "sigo.example.com",
      official: false,
      changed: true,
    }));
  const host = {
    titleBar: "native" as const,
    onAccountChange: () => () => undefined,
    account: async () =>
      options.accountState ?? {
        kind: "signed_out" as const,
        server: "api.sigo.sh",
        official: true,
        providers: ["github", "google"],
      },
    signIn,
    openBrowserAgain,
    cancelSignIn,
    setService,
  } as unknown as DesktopWorkbench;

  const workbench: Workbench = {
    client: { target: { via: "local", environmentId: "env-1" } } as unknown as EnvironmentClient,
    host: true,
    environmentId: "env-1",
    local: true,
    localEnvironmentId: "env-1",
    service: new URL("https://api.sigo.sh"),
    relayAccount: undefined,
  };

  const rootRoute = createRootRouteWithContext<{ host?: DesktopWorkbench }>()({
    component: () => (
      <QueryClientProvider client={queryClient}>
        <WorkbenchContext.Provider value={workbench}>{ui}</WorkbenchContext.Provider>
      </QueryClientProvider>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({
      initialEntries: [options.initialEntry ?? "/?settings=account"],
    }),
    context: { host },
  });

  const rendered = render(<RouterProvider router={router} />);
  return { signIn, openBrowserAgain, cancelSignIn, setService, unmount: rendered.unmount };
}

describe("DesktopSignIn (DeskDevices signed-out phases)", () => {
  test("signedOut phase renders Not Signed In header, single Sign in button, and Server row without provider buttons", async () => {
    const { signIn } = renderInDesktop(
      <DesktopSignIn
        state={{
          kind: "signed_out",
          server: "api.sigo.sh",
          official: true,
          providers: ["github", "google"],
        }}
      />,
    );

    expect(await screen.findByRole("heading", { name: "Not Signed In" })).toBeVisible();
    const account = screen.getByRole("region", { name: "Account" });
    expect(within(account).getByText("Get started")).toBeVisible();
    expect(within(account).getByText(/Terminals here work without an account/)).toBeVisible();
    expect(within(account).queryByRole("button", { name: /GitHub/i })).toBeNull();
    expect(within(account).queryByRole("button", { name: /Google/i })).toBeNull();

    const button = within(account).getByRole("button", { name: "Sign in" });
    expect(button).toHaveAttribute("data-variant", "accent");
    fireEvent.click(button);
    expect(signIn).toHaveBeenCalledWith();

    // Server row is drawn with the self-hosted switch entry (SIGO-405).
    expect(within(account).getByText("Server")).toBeVisible();
    expect(
      within(account).getByText("Official · accounts and relay run on Sigo's service"),
    ).toBeVisible();
    expect(within(account).getByRole("button", { name: "Use self-hosted server" })).toBeVisible();
  });

  test("signingIn phase renders Cancel and Open browser again wired to bridge and hides server switch", async () => {
    const { cancelSignIn, openBrowserAgain } = renderInDesktop(
      <DesktopSignIn
        state={{
          kind: "signing_in",
          server: "api.sigo.sh",
          official: true,
        }}
      />,
    );

    const account = await screen.findByRole("region", { name: "Account" });
    expect(within(account).getByText("Finish signing in in your browser")).toBeVisible();
    expect(within(account).queryByRole("button", { name: "Sign in" })).toBeNull();
    expect(within(account).queryByRole("button", { name: "Use self-hosted server" })).toBeNull();
    expect(within(account).queryByLabelText("Server address")).toBeNull();

    fireEvent.click(within(account).getByRole("button", { name: "Open browser again" }));
    expect(openBrowserAgain).toHaveBeenCalledTimes(1);

    fireEvent.click(within(account).getByRole("button", { name: "Cancel" }));
    expect(cancelSignIn).toHaveBeenCalledTimes(1);
  });

  test("self-hosted server switch expands inline inside Account card, shows inline probe errors, and switches back to official", async () => {
    const setService = vi
      .fn<(address: string | null) => Promise<DesktopServiceResult>>()
      .mockResolvedValueOnce({ ok: false, reason: "not_sigo" })
      .mockResolvedValueOnce({
        ok: true,
        server: "sigo.example.com",
        official: false,
        changed: true,
      });

    const { unmount } = renderInDesktop(
      <DesktopSignIn
        state={{
          kind: "signed_out",
          server: "api.sigo.sh",
          official: true,
          providers: ["github", "google"],
        }}
      />,
      { setService },
    );

    const account = await screen.findByRole("region", { name: "Account" });
    fireEvent.click(within(account).getByRole("button", { name: "Use self-hosted server" }));

    // Expands inline inside Account card; trigger hides; no second dialog.
    expect(within(account).queryByRole("button", { name: "Use self-hosted server" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    const input = within(account).getByLabelText("Server address");
    expect(input).toHaveAttribute("type", "url");
    expect(input).toHaveAttribute("placeholder", "https://sigo.example.com");

    // Clicking "Use the official server" while already on official collapses without IPC.
    fireEvent.click(within(account).getByRole("button", { name: "Use the official server" }));
    expect(within(account).queryByLabelText("Server address")).toBeNull();
    expect(setService).not.toHaveBeenCalled();

    // Re-expand and submit an invalid / non-Sigo URL -> inline error stays visible inside Account card.
    fireEvent.click(within(account).getByRole("button", { name: "Use self-hosted server" }));
    const addressInput = within(account).getByLabelText("Server address");
    fireEvent.change(addressInput, { target: { value: "https://plain.example.com" } });
    fireEvent.click(within(account).getByRole("button", { name: "Continue" }));

    await waitFor(() => {
      expect(within(account).getByRole("alert")).toHaveTextContent(
        "This address is not a Sigo service.",
      );
    });
    expect(setService).toHaveBeenNthCalledWith(1, "https://plain.example.com");
    expect(within(account).getByLabelText("Server address")).toBeVisible();

    // Submitting a valid self-hosted URL calls setService and collapses the inline row.
    fireEvent.change(within(account).getByLabelText("Server address"), {
      target: { value: "https://sigo.example.com" },
    });
    fireEvent.click(within(account).getByRole("button", { name: "Continue" }));
    await waitFor(() => {
      expect(within(account).queryByLabelText("Server address")).toBeNull();
    });
    expect(setService).toHaveBeenNthCalledWith(2, "https://sigo.example.com");
    unmount();

    // When currently on a self-hosted server, row shows host and allows returning to official.
    const backToOfficial = vi.fn(async () => ({
      ok: true as const,
      server: "api.sigo.sh",
      official: true,
      changed: true,
    }));
    renderInDesktop(
      <DesktopSignIn
        state={{
          kind: "signed_out",
          server: "sigo.example.com",
          official: false,
          providers: ["github"],
        }}
      />,
      { setService: backToOfficial },
    );
    const customAccount = await screen.findByRole("region", { name: "Account" });
    expect(within(customAccount).getByText("sigo.example.com · self-hosted server")).toBeVisible();
    fireEvent.click(within(customAccount).getByRole("button", { name: "Use the official server" }));
    await waitFor(() => {
      expect(backToOfficial).toHaveBeenCalledWith(null);
    });
  });

  test("failed phase shows inline error title and Try again button", async () => {
    const { signIn } = renderInDesktop(
      <DesktopSignIn
        state={{
          kind: "signed_out",
          server: "api.sigo.sh",
          official: true,
          providers: ["github", "google"],
          failed: "sign_in_failed",
        }}
      />,
    );

    const account = await screen.findByRole("region", { name: "Account" });
    expect(within(account).getByText("Sign-in did not finish")).toBeVisible();
    expect(
      within(account).getByText(
        "The browser did not return to Sigo. Check your connection, then try again.",
      ),
    ).toBeVisible();
    const retry = within(account).getByRole("button", { name: "Try again" });
    fireEvent.click(retry);
    expect(signIn).toHaveBeenCalledTimes(1);
  });

  test("cliLinked phase names the linked account and falls back safely when name is absent", async () => {
    const { unmount } = renderInDesktop(
      <DesktopSignIn
        state={{
          kind: "signed_out",
          server: "api.sigo.sh",
          official: true,
          providers: ["github", "google"],
          linked: { server: "api.sigo.sh", accountName: "zio-314" },
        }}
      />,
    );

    const account = await screen.findByRole("region", { name: "Account" });
    expect(account).toHaveTextContent(
      "Already linked to zio-314 with sigo computer link. Sign in to manage it here.",
    );
    unmount();

    renderInDesktop(
      <DesktopSignIn
        state={{
          kind: "signed_out",
          server: "api.sigo.sh",
          official: true,
          providers: ["github", "google"],
          linked: { server: "api.sigo.sh" },
        }}
      />,
    );
    const fallbackAccount = await screen.findByRole("region", { name: "Account" });
    expect(fallbackAccount).toHaveTextContent(
      "Already linked to an account with sigo computer link. Sign in to manage it here.",
    );
  });

  test("unavailable state (no official service configured) still exposes self-hosted server switch", async () => {
    const setService = vi.fn(async () => ({
      ok: true as const,
      server: "sigo.example.com",
      official: false,
      changed: true,
    }));

    renderInDesktop(<DesktopSignIn state={{ kind: "unavailable" }} />, { setService });

    expect(await screen.findByRole("heading", { name: "Not Signed In" })).toBeVisible();
    const account = screen.getByRole("region", { name: "Account" });
    expect(account).toHaveTextContent("No account service configured");
    expect(within(account).queryByRole("button", { name: "Sign in" })).toBeNull();
    expect(
      within(account).getByText("Not configured · choose a self-hosted server to sign in"),
    ).toBeVisible();

    fireEvent.click(within(account).getByRole("button", { name: "Use self-hosted server" }));
    const input = within(account).getByLabelText("Server address");
    expect(input).toHaveAttribute("data-slot", "input-control");
    expect(within(account).queryByRole("button", { name: "Use the official server" })).toBeNull();
    expect(within(account).getByRole("button", { name: "Cancel" })).toBeVisible();

    // Cancel collapses cleanly without calling IPC.
    fireEvent.click(within(account).getByRole("button", { name: "Cancel" }));
    expect(within(account).queryByLabelText("Server address")).toBeNull();
    expect(setService).not.toHaveBeenCalled();

    // Submitting a self-hosted URL calls setService.
    fireEvent.click(within(account).getByRole("button", { name: "Use self-hosted server" }));
    fireEvent.change(within(account).getByLabelText("Server address"), {
      target: { value: "https://sigo.example.com" },
    });
    fireEvent.click(within(account).getByRole("button", { name: "Continue" }));
    await waitFor(() => {
      expect(setService).toHaveBeenCalledWith("https://sigo.example.com");
    });
  });
});

describe("DeskSettingsNav account card", () => {
  test("signed-out nav starts with Not signed in account card without plan tag and drops Account and devices nav item", async () => {
    renderInDesktop(
      <DeskSettingsNav
        section="account"
        sections={["general", "appearance", "keyboard", "account", "plan"]}
      />,
    );

    const nav = await screen.findByRole("navigation", { name: "Settings" });
    const card = within(nav).getByRole("link", { name: "Not signed in Account" });
    expect(card).toHaveAttribute("aria-current", "page");
    expect(card).toHaveTextContent("Not signed in");
    expect(card).toHaveTextContent("Account");
    expect(card).not.toHaveTextContent("Pro");
    expect(within(nav).queryByRole("link", { name: "Account and devices" })).toBeNull();
    expect(within(nav).getByRole("link", { name: "General" })).toBeVisible();
  });

  test("signed-in nav shows user name and initial in the top account card", async () => {
    renderInDesktop(
      <DeskSettingsNav
        section="appearance"
        sections={["general", "appearance", "keyboard", "account", "plan"]}
      />,
      {
        initialEntry: "/?settings=appearance",
        accountState: {
          kind: "signed_in",
          account: { name: "zio-314", email: "zio@example.com" },
          server: "api.sigo.sh",
          official: true,
          link: "linked",
        },
      },
    );

    const nav = await screen.findByRole("navigation", { name: "Settings" });
    const card = await within(nav).findByRole("link", { name: "zio-314 Account" });
    expect(card).not.toHaveAttribute("aria-current");
    expect(card).toHaveTextContent("Z");
    expect(card).toHaveTextContent("zio-314");
    expect(card).toHaveTextContent("Account");
  });

  test("top account card surfaces pending device notices with a badge and accessible count", async () => {
    renderInDesktop(
      <DeskSettingsNav
        section="appearance"
        sections={["general", "appearance", "keyboard", "account", "plan"]}
        noticeCount={1}
      />,
      {
        initialEntry: "/?settings=appearance",
        accountState: {
          kind: "signed_in",
          account: { name: "zio-314", email: "zio@example.com" },
          server: "api.sigo.sh",
          official: true,
          link: "linked",
        },
      },
    );

    const nav = await screen.findByRole("navigation", { name: "Settings" });
    const card = await within(nav).findByRole("link", {
      name: "zio-314 Account, 1 pending device notice",
    });
    expect(card.querySelector('[data-slot="notice-dot"]')).not.toBeNull();
  });

  test("General carries a dot while a module of this computer is degraded", async () => {
    renderInDesktop(
      <DeskSettingsNav section="account" sections={["general", "account"]} computerNotice />,
    );
    const general = await screen.findByRole("link", {
      name: "General, this computer needs attention",
    });
    expect(general.querySelector('[data-slot="notice-dot"]')).not.toBeNull();
  });
});
