import { describeHostDaemonHolder, type HostDaemonStatus } from "@sigo/environment/contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";

import {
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
  SettingsPage,
  SettingsRow,
  SettingsSection,
  Skeleton,
} from "../../ui/index.ts";
import { useDaemonState, useDegradedModules } from "../desktop/daemon-state.ts";
import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { useUpdateDesktop } from "../desktop/use-desktop-updates.ts";
import { useHostDaemonStatus } from "../environment/use-local-environment.ts";
import { copyText } from "../files/file-view-shared.tsx";
import {
  ComputerServiceView,
  type ComputerServiceAction,
  type ComputerServiceViewProps,
} from "./computer-service-view.tsx";
import {
  computerServiceSchema,
  computerServiceState,
  type ComputerService,
} from "./computer-service.ts";
import { DesktopUpdatesSection } from "./desktop-updates.tsx";
import { LoginItemRow } from "./login-item-row.tsx";

// "This computer" in Settings (DeskComputerService, decisions 0152 and 0158): the computer's state and its one action, with
// the diagnosis of a failed start, degraded modules, or the update that is needed, then Start at login on Desktop.
// "Remove Sigo from this computer" lives under General > Advanced (DeskSettingsGeneral) and confirms.

type ComputerServiceControls = NonNullable<DesktopWorkbench["computerService"]>;

const computerServiceKey = ["desktop-computer-service"] as const;

/**
 * Standalone Settings for a Desktop without a Host daemon (DeskComputerOffline): no local Environment exists yet, so only
 * what the main process knows is shown. An update may be the fix, so Updates stays available.
 */
export function OfflineComputerSettings() {
  const updatable = useDesktopBridge()?.updates !== undefined;
  const removable = useSigoRemovable();
  return (
    <main className="min-h-dvh bg-surface-pane">
      <div aria-hidden="true" className="desktop-titlebar-clearance" />
      <SettingsPage className="mx-auto pt-4">
        {/* The dialog's page title (decision 0158), 20px above the first section */}
        <h1 className="-mb-4 text-xl leading-6.5 font-semibold tracking-[-0.01em] text-fg">
          Settings
        </h1>
        <DesktopComputerStatus />
        {updatable && <DesktopUpdatesSection />}
        {removable && (
          <SettingsSection title="Advanced">
            <SettingsGroup>
              <RemoveSigoRow />
            </SettingsGroup>
          </SettingsSection>
        )}
      </SettingsPage>
    </main>
  );
}

/** Who keeps this computer online when Desktop does not manage it. */
function describe({ host, ...holder }: HostDaemonStatus): { detail: string } {
  const { detail } = describeHostDaemonHolder({ host, ...holder });
  if (host === "desktop")
    return { detail: `Kept online by the ${detail}, even after you quit Sigo` };
  return { detail: `Kept online by the ${detail}. Stopping it there takes this computer offline` };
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
  const { controls, query } = useComputerService();
  const loginItem = desktop && <LoginItemRow />;
  if (controls && query.isPending) {
    return (
      <SettingsSection title="This computer">
        <Skeleton className="h-13 w-full" />
      </SettingsSection>
    );
  }
  return controls ? (
    <DesktopComputerService controls={controls} service={query.data ?? null}>
      {loginItem}
    </DesktopComputerService>
  ) : (
    <ForegroundComputerStatus>{loginItem}</ForegroundComputerStatus>
  );
}

function DesktopComputerService({
  controls,
  service,
  children,
}: {
  controls: ComputerServiceControls;
  service: ComputerService | null;
  children: ReactNode;
}) {
  const desktop = useDesktopBridge();
  const daemon = useDaemonState();
  const degraded = useDegradedModules({ follow: true });
  const change = useChangeComputerService(controls);
  const update = useUpdateDesktop();
  const state = computerServiceState(service, daemon);
  const props = {
    state,
    degraded,
    updateLabel: update.label,
    busy: Boolean(service?.busy) || change.isPending || update.isPending,
    failed: change.isError,
    onAction: (action: ComputerServiceAction) =>
      action === "update-desktop" ? update.run() : change.mutate(action),
    onCopy: (text: string) => copyText(text, "Couldn't copy.", desktop),
    children,
  };
  if (!service && state.kind === "running") return <ForegroundComputerStatus {...props} />;
  return (
    <ComputerServiceView
      {...props}
      managed={service !== null}
      serving={Boolean(service?.serving)}
    />
  );
}

/** General > Advanced row: stops Sigo running in the background and removes it from login after an alert dialog confirms. */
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
          <span className="text-danger">Couldn't remove Sigo. Try again</span>
        ) : (
          "Stops it running in the background and disconnects your other devices"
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
        Remove…
      </Button>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent data-workbench-settings="" className={COMPACT_CONFIRM_CLASS.content}>
          <AlertDialogHeader className={COMPACT_CONFIRM_CLASS.header}>
            <AlertDialogTitle className={COMPACT_CONFIRM_CLASS.title}>
              Remove Sigo from this computer?
            </AlertDialogTitle>
            <AlertDialogDescription className={COMPACT_CONFIRM_CLASS.description}>
              Sigo stops running in the background and won't start at login, so your other devices
              can no longer reach this computer. You can then uninstall the app as usual.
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

const copyInBrowser = (text: string) => copyText(text, "Couldn't copy.");

/** A computer that Desktop does not keep online: the CLI runs Sigo, or this Desktop is an unpackaged build. */
function ForegroundComputerStatus({
  degraded,
  onCopy = copyInBrowser,
  children,
}: Partial<Pick<ComputerServiceViewProps, "degraded" | "onCopy" | "children">>) {
  const hostDaemon = useHostDaemonStatus();
  if (hostDaemon.data)
    return (
      <ComputerServiceView
        state={{ kind: "running" }}
        running={describe(hostDaemon.data)}
        {...(degraded && { degraded })}
        managed={false}
        serving
        onAction={() => undefined}
        onCopy={onCopy}
      >
        {children}
      </ComputerServiceView>
    );
  return (
    <SettingsSection title="This computer">
      {hostDaemon.isPending && <Skeleton className="h-13 w-full" />}
      {hostDaemon.isError && (
        <SettingsGroup>
          <SettingsRow
            role="status"
            label={
              <span className="text-status-attention">Couldn't read this computer's state</span>
            }
            description="Sigo may be restarting. Your other devices can't connect until it's back"
          />
          {children}
        </SettingsGroup>
      )}
    </SettingsSection>
  );
}
