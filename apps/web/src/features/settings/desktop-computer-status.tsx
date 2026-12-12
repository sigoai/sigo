import { describeHostDaemonHolder, type HostDaemonStatus } from "@sigo/environment/contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { z } from "zod";

import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
  Skeleton,
} from "../../ui/index.ts";
import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { useHostDaemonStatus } from "../environment/use-local-environment.ts";

const computerServiceSchema = z.object({
  status: z.enum(["running", "offline", "starting", "attention", "removed"]),
  serving: z.boolean(),
  busy: z.boolean(),
});
type ComputerService = z.infer<typeof computerServiceSchema>;
type ComputerServiceControls = NonNullable<DesktopWorkbench["computerService"]>;

const computerCopy = {
  running: [
    "Computer service is running",
    "Sigo stays running on this computer after you quit the app.",
  ],
  offline: ["Computer offline", "Other devices cannot connect until you go online."],
  starting: ["Starting computer service", "Other devices can connect once the service is ready."],
  attention: [
    "Computer service needs attention",
    "Try again to restore access from your other devices.",
  ],
  removed: [
    "Computer service removed",
    "The background service and its system registration were removed.",
  ],
} satisfies Record<ComputerService["status"], [string, string]>;

const computerServiceKey = ["desktop-computer-service"] as const;

/** Standalone General settings for an offline Desktop with no local Environment route. */
export function OfflineComputerSettings() {
  return (
    <main className="min-h-dvh bg-surface-card">
      <div aria-hidden="true" className="desktop-titlebar-clearance" />
      <div className="mx-auto flex max-w-180 flex-col gap-4 px-panel-p pt-4 pb-8">
        <h1 className="text-body-lg font-semibold text-fg">Settings</h1>
        <DesktopComputerStatus />
      </div>
    </main>
  );
}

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

export function DesktopComputerStatus() {
  const desktop = useDesktopBridge();
  const queryClient = useQueryClient();
  useEffect(
    () =>
      desktop?.onHostDaemonChange(() => {
        void queryClient.invalidateQueries({ queryKey: ["local-environment"] });
        void queryClient.invalidateQueries({ queryKey: computerServiceKey });
      }),
    [desktop, queryClient],
  );
  const controls = desktop?.computerService;
  const managed = useQuery({
    queryKey: computerServiceKey,
    queryFn: async () => computerServiceSchema.nullable().parse(await controls?.state()),
    enabled: controls !== undefined,
  });

  if (controls && managed.isPending) {
    return (
      <SettingsSection title="This computer">
        <Skeleton className="h-15.5 w-full" />
      </SettingsSection>
    );
  }
  if (controls && managed.data) {
    return <ManagedComputerStatus controls={controls} service={managed.data} />;
  }
  return <ForegroundComputerStatus />;
}

function ManagedComputerStatus({
  controls,
  service,
}: {
  controls: ComputerServiceControls;
  service: ComputerService;
}) {
  const queryClient = useQueryClient();
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const change = useMutation({
    mutationFn: async (action: Parameters<ComputerServiceControls["change"]>[0]) => {
      if ((await controls.change(action)) !== true)
        throw new Error("Computer service action failed.");
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: computerServiceKey }),
  });
  const [label, description] = computerCopy[service.status];
  const busy = service.busy || change.isPending;
  return (
    <SettingsSection title="This computer">
      <SettingsGroup>
        <SettingsRow label={label} description={description}>
          {service.status !== "starting" && (
            <Button
              size="small"
              variant="secondary"
              disabled={busy}
              onClick={() => change.mutate(service.serving ? "stop" : "start")}
            >
              {service.serving ? "Go offline" : "Go online"}
            </Button>
          )}
        </SettingsRow>
        {service.status !== "removed" && (
          <SettingsRow
            label="Remove Sigo from this computer"
            description="Stops the computer service and removes its system registration."
          >
            <Button
              size="small"
              variant="secondary"
              disabled={busy}
              onClick={() => setConfirmRemoval(true)}
            >
              Remove Sigo...
            </Button>
          </SettingsRow>
        )}
      </SettingsGroup>
      {change.isError && (
        <Alert variant="destructive">
          <AlertDescription>Could not make that change. Please try again.</AlertDescription>
        </Alert>
      )}
      <AlertDialog open={confirmRemoval} onOpenChange={setConfirmRemoval}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove Sigo from this computer?</AlertDialogTitle>
            <AlertDialogDescription>
              This stops the computer service, removes its system registration, and turns off launch
              at login. You can then uninstall the app as usual.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => change.mutate("uninstall")}>
              Remove Sigo
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsSection>
  );
}

function ForegroundComputerStatus() {
  const hostDaemon = useHostDaemonStatus();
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
