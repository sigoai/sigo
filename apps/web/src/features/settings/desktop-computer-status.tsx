import { describeHostDaemonHolder, type HostDaemonStatus } from "@sigo/environment/contract";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import {
  Alert,
  AlertDescription,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
  Skeleton,
} from "../../ui/index.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { useHostDaemonStatus } from "../environment/use-local-environment.ts";

// Host daemon status on the "General" settings page (shared by desktop and local browser): reads `/api/companion`
// from the local Host daemon and reports who runs it. No dedicated board: reuses Settings section headings and General row styling.

function describe({ host, ...holder }: HostDaemonStatus): { title: string; detail: string } {
  const { detail } = describeHostDaemonHolder({ host, ...holder });
  if (host === "desktop")
    return {
      title: "Computer service is running",
      detail: `Managed by ${detail}. Keeps running in the background after closing the window so your phone can still connect to this computer.`,
    };
  return {
    title: "Computer service is running from the CLI",
    detail: `${detail} is running the service for this computer. Stopping it in that terminal takes this computer offline.`,
  };
}

/** Host daemon status section: whether managed by desktop or CLI; explains auto-recovery if unreadable while restarting. */
export function DesktopComputerStatus() {
  const hostDaemon = useHostDaemonStatus();
  const desktop = useDesktopBridge();
  const queryClient = useQueryClient();
  // Desktop: refetch local state when the host reports a Host daemon lifecycle change (restart or blocked by CLI).
  useEffect(
    () =>
      desktop?.onHostDaemonChange(() => {
        void queryClient.invalidateQueries({ queryKey: ["local-environment"] });
      }),
    [desktop, queryClient],
  );
  const text = hostDaemon.data && describe(hostDaemon.data);
  return (
    <SettingsSection title="This computer">
      {hostDaemon.isPending && <Skeleton className="h-15.5 w-full" />}
      {hostDaemon.isError && (
        <Alert variant="destructive">
          <AlertDescription>
            Could not read this computer's status. The service may be restarting. Phones cannot
            connect until it is available again.
          </AlertDescription>
        </Alert>
      )}
      {text && (
        <SettingsGroup role="status">
          <SettingsRow label={text.title} description={text.detail} />
        </SettingsGroup>
      )}
    </SettingsSection>
  );
}
