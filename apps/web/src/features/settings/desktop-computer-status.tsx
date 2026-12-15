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
  COMPACT_CONFIRM_CLASS,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
  Skeleton,
} from "../../ui/index.ts";
import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { useHostDaemonStatus } from "../environment/use-local-environment.ts";

// DeskComputerService (decision 0140): "This computer" holds only the service status and its one action;
// "Remove Sigo from this computer" lives under General > Advanced (DeskSettingsGeneral) and confirms.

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
  const removable = useSigoRemovable();
  return (
    <main className="min-h-dvh bg-surface-card">
      <div aria-hidden="true" className="desktop-titlebar-clearance" />
      <div className="mx-auto flex max-w-180 flex-col gap-6 px-panel-p pt-4 pb-8">
        <h1 className="text-body-lg font-semibold text-fg">Settings</h1>
        <DesktopComputerStatus />
        {removable && (
          <SettingsSection title="Advanced">
            <SettingsGroup>
              <RemoveSigoRow />
            </SettingsGroup>
          </SettingsSection>
        )}
      </div>
    </main>
  );
}

function describe({ host, ...holder }: HostDaemonStatus): { title: string; detail: string } {
  const { detail } = describeHostDaemonHolder({ host, ...holder });
  if (host === "desktop")
    return {
      title: "Computer service is running",
      detail: `Run by the ${detail}. It keeps running after you quit the app.`,
    };
  return {
    title: "Computer service is running from the CLI",
    detail: `${detail}. Stopping it there takes this computer offline.`,
  };
}

/** The managed computer service of this Desktop; `controls` is undefined in the browser and in CLI-hosted setups. */
function useComputerService() {
  const controls = useDesktopBridge()?.computerService;
  const query = useQuery({
    queryKey: computerServiceKey,
    queryFn: async () => computerServiceSchema.nullable().parse(await controls?.state()),
    enabled: controls !== undefined,
  });
  return { controls, query };
}

function useChangeComputerService(controls: ComputerServiceControls) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (action: Parameters<ComputerServiceControls["change"]>[0]) => {
      if ((await controls.change(action)) !== true)
        throw new Error("Computer service action failed.");
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: computerServiceKey }),
  });
}

/** Whether "Remove Sigo from this computer" applies: a managed computer service that is still installed. */
export function useSigoRemovable(): boolean {
  const service = useComputerService().query.data;
  return service !== undefined && service !== null && service.status !== "removed";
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
  const { controls, query: managed } = useComputerService();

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
  const change = useChangeComputerService(controls);
  const [label, description] = computerCopy[service.status];
  const attention = service.status === "attention";
  // Going online again after attention or removal is the fix, so it is the accent action; Go offline stays quiet.
  const fix = attention || service.status === "removed";
  return (
    <SettingsSection title="This computer">
      <SettingsGroup>
        <SettingsRow
          label={attention ? <span className="text-status-attention">{label}</span> : label}
          description={description}
        >
          {service.status !== "starting" && (
            <Button
              size="small"
              variant={fix ? "accent" : "secondary"}
              disabled={service.busy || change.isPending}
              onClick={() => change.mutate(service.serving ? "stop" : "start")}
            >
              {service.serving ? "Go offline" : "Go online"}
            </Button>
          )}
        </SettingsRow>
      </SettingsGroup>
      {change.isError && (
        <Alert variant="destructive">
          <AlertDescription>Could not make that change. Please try again.</AlertDescription>
        </Alert>
      )}
    </SettingsSection>
  );
}

/** General > Advanced row: removes the computer service and its system registration after an alert dialog confirms. */
export function RemoveSigoRow() {
  const { controls, query } = useComputerService();
  const service = query.data;
  if (!controls || !service || service.status === "removed") return null;
  return <RemoveSigo controls={controls} busy={service.busy} />;
}

function RemoveSigo({ controls, busy }: { controls: ComputerServiceControls; busy: boolean }) {
  const [confirming, setConfirming] = useState(false);
  const change = useChangeComputerService(controls);
  return (
    <SettingsRow
      label="Remove Sigo from this computer"
      description={
        change.isError ? (
          <span className="text-danger">Could not remove Sigo. Please try again.</span>
        ) : (
          "Stops the computer service and removes its system registration"
        )
      }
    >
      <Button
        size="small"
        variant="secondary"
        aria-haspopup="dialog"
        className="text-danger"
        disabled={busy || change.isPending}
        onClick={() => setConfirming(true)}
      >
        Remove Sigo...
      </Button>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent className={COMPACT_CONFIRM_CLASS.content}>
          <AlertDialogHeader className={COMPACT_CONFIRM_CLASS.header}>
            <AlertDialogTitle className={COMPACT_CONFIRM_CLASS.title}>
              Remove Sigo from this computer?
            </AlertDialogTitle>
            <AlertDialogDescription className={COMPACT_CONFIRM_CLASS.description}>
              This stops the computer service, removes its system registration, and turns off launch
              at login. You can then uninstall the app as usual.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className={COMPACT_CONFIRM_CLASS.footer}>
            <AlertDialogCancel size="small">Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              size="small"
              onClick={() => change.mutate("uninstall")}
            >
              Remove Sigo
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsRow>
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
