import { createFileRoute, Outlet, useSearch } from "@tanstack/react-router";

import { useBrowserAccountSession } from "../features/account/account-session.ts";
import { selectedService } from "../features/account/service-choice.ts";
import { useDesktopHost } from "../features/desktop-host/use-desktop-host.ts";
import { WebShell } from "../features/shell/web-shell.tsx";

/**
 * Frame of every page after sign-in. In Desktop (`host: "desktop"`) the pages stand alone, and
 * without a Service or a session the page below says what to do.
 */
function ShellLayoutRoute() {
  const desktopHost = useDesktopHost();
  return desktopHost ? <Outlet /> : <BrowserLayout />;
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
