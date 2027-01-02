import { readRelayOrigin } from "@sigo/relay/contract";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  ClientOnly,
  createRootRouteWithContext,
  HeadContent,
  Outlet,
  retainSearchParams,
  Scripts,
} from "@tanstack/react-router";
import { lazy, Suspense, type ReactNode } from "react";
import { z } from "zod";

import { SignOutGate } from "../features/account/sign-out-gate.tsx";
import { DesktopHostBridgeSync } from "../features/desktop-host/desktop-host-bridge-sync.tsx";
import { DesktopHostContext } from "../features/desktop-host/use-desktop-host.ts";
import { DevHud } from "../features/dev-hud/dev-hud.tsx";
import { devInstance } from "../features/environment/dev-instance.ts";
import { settingsParamSchema } from "../features/settings/settings-links.ts";
import type { RouterContext } from "../router.tsx";
import { ModalStackProvider } from "../ui/modal-stack-provider.tsx";
import { MotionProvider } from "../ui/motion/index.ts";
import { Toaster } from "../ui/sonner.tsx";

import stylesUrl from "../styles.css?url";

/** Not in the first load of a browser, which has no use for it. */
const DesktopKeptMessages = lazy(() =>
  import("../features/desktop-host/desktop-kept-messages.tsx").then((module) => ({
    default: module.DesktopKeptMessages,
  })),
);

/**
 * Root route search params: `settings` opens the Settings modal; `service` points to the user-chosen Sigo Service (Account + Relay), accepting only https origins
 * (local dev allows http://127.0.0.1). Invalid values are dropped and fall back to the official Service (`selectedService`); without an official Service, the page prompts to enter via a Service link instead of rendering blank.
 */
const rootSearchSchema = z.object({
  service: z
    .string()
    .refine((value) => readRelayOrigin(value) !== undefined)
    .optional()
    .catch(undefined),
  /** Settings modal section overlaid on the current page (see features/settings/settings-links.ts); not retained across navigation. */
  settings: settingsParamSchema,
  methodResult: z
    .enum(["added", "failed", "email_taken", "identity_taken", "sign_in_again"])
    .optional()
    .catch(undefined),
  methodProvider: z.enum(["github", "google", "apple", "lark"]).optional().catch(undefined),
});

export const Route = createRootRouteWithContext<RouterContext>()({
  validateSearch: rootSearchSchema,
  // Preserve the current `service` across all in-app links and navigations so self-hosted Services do not snap back to the official Service.
  search: { middlewares: [retainSearchParams(["service"])] },
  head: () => ({
    meta: [
      { charSet: "UTF-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1.0" },
      // `pnpm dev`: include the instance name in the title to distinguish multiple worktree tabs at a glance.
      { title: devInstance ? `Sigo · ${devInstance.name}` : "Sigo" },
    ],
    links: [
      { rel: "stylesheet", href: stylesUrl },
      // Small brand icon variants (SIGO-275, exported via pnpm brand:generate): SVG adapts to light/dark themes; PNG is the fallback when SVG is unsupported.
      { rel: "icon", href: "/favicon-32.png", sizes: "32x32", type: "image/png" },
      { rel: "icon", href: "/favicon-16.png", sizes: "16x16", type: "image/png" },
      { rel: "icon", href: "/favicon.svg", type: "image/svg+xml" },
      { rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
    ],
  }),
  shellComponent: RootDocument,
  component: RootLayout,
});

/** SPA shell document: prerendered at build time into `index.html` at the bundle root. */
function RootDocument({ children }: { children: ReactNode }) {
  return (
    // Appearance bootstrap (`.dark`, `data-density`) intentionally sets root attributes before hydration.
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* First-frame appearance bootstrap (see public/appearance-boot.js header): synchronous script running before the bundle. */}
        <script src="/appearance-boot.js" />
        <HeadContent />
      </head>
      <body>
        {/* Styles target `body > #root` for the page header; keep this wrapper. */}
        <div id="root">
          <ModalStackProvider>{children}</ModalStackProvider>
        </div>
        <Scripts />
      </body>
    </html>
  );
}

/**
 * Render child routes only after hydration: this region is empty in the prerendered SPA shell, and hydration waits for Start's hydrate to finish,
 * during which the router may already load child routes on the client and cause a first-frame mismatch (React #418, observed in SIGO-120).
 * `ClientOnly` keeps both the shell and the first client frame empty, mounting child routes once hydrated.
 */
function RootLayout() {
  const { queryClient, desktopHost } = Route.useRouteContext();
  const content = (
    <>
      {desktopHost && (
        <>
          <DesktopHostBridgeSync />
          <Suspense>
            <DesktopKeptMessages desktopHost={desktopHost} />
          </Suspense>
        </>
      )}
      <Outlet />
      <DevHud />
      <Toaster containerAriaLabel="Notifications" />
    </>
  );
  return (
    <QueryClientProvider client={queryClient}>
      <DesktopHostContext value={desktopHost}>
        <MotionProvider>
          <ClientOnly>{desktopHost ? content : <SignOutGate>{content}</SignOutGate>}</ClientOnly>
        </MotionProvider>
      </DesktopHostContext>
    </QueryClientProvider>
  );
}
