import { createFileRoute, Outlet, useSearch } from "@tanstack/react-router";

import { useBrowserAccountSession } from "../features/account/account-session.ts";
import { selectedService } from "../features/account/service-choice.ts";
import { DesktopHome } from "../features/desktop-host/desktop-home.tsx";
import { useDesktopHost } from "../features/desktop-host/use-desktop-host.ts";
import { WebShell } from "../features/shell/web-shell.tsx";

/**
 * Frame of every page after sign-in. In Desktop (`host: "desktop"`) its tabs show
 * the pages, so the routes below only guard them. In the browser, without a Service or a session,
 * the page below says what to do.
 */
function ShellLayoutRoute() {
  const desktopHost = useDesktopHost();
  return desktopHost ? <DesktopHome desktopHost={desktopHost} /> : <BrowserLayout />;
}

function BrowserLayout() {
  const service = selectedService(useSearch({ strict: false }));
  const session = useBrowserAccountSession(service).data;
  if (!service || !session) return <Outlet />;
  return (
    <WebShell service={service} accountId={session.user.id}>
      <Outlet />
    </WebShell>
  );
}

export const Route = createFileRoute("/_shell")({ component: ShellLayoutRoute });
