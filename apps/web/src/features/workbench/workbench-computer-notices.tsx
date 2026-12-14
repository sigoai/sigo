import { EnvironmentUpdateRequired } from "@sigo/environment/client";
import { Link } from "@tanstack/react-router";
import { createPortal } from "react-dom";

import {
  Alert,
  AlertDescription,
  Button,
  buttonVariants,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  cn,
  Skeleton,
} from "../../ui/index.ts";
import { DesktopCoreLost } from "../desktop/desktop-core-lost.tsx";
import { ApprovalRequests, WaitingForApproval } from "../devices/approval-views.tsx";
import { NewDeviceNotices } from "../devices/device-views.tsx";
import type { useDeviceActions, useNewDevices } from "../devices/use-devices.ts";
import { devInstance } from "../environment/dev-instance.ts";
import { browserDeviceLabel } from "../environment/device-label.ts";
import type { useEnvironmentActions, useEnvironmentQuery } from "../environment/use-environment.ts";
import { WorkbenchConnectionBanner } from "./connection-banners.tsx";
import type { PaneInterruption, useCoreReconnect } from "./core-link.ts";
import type { useWorkbench } from "./workbench-context.ts";
import { REFUSALS } from "./workbench-frame-route.ts";

// Connection and authorization notices for one computer's main area: pending, unreachable, approval,
// remote refusal, local credential, pending devices, and new-device notices.

export function ComputerNotices({
  environment,
  local,
  localCore,
  result,
  update,
  errorText,
  isTrusted,
  newDevices,
  desktop,
  client,
  logout,
  authorize,
  approve,
  deny,
  confirm,
  revoke,
}: {
  environment: ReturnType<typeof useEnvironmentQuery>;
  local: boolean;
  localCore: boolean;
  result: ReturnType<typeof useEnvironmentQuery>["data"];
  update: EnvironmentUpdateRequired | undefined;
  errorText: string;
  isTrusted: boolean;
  newDevices: ReturnType<typeof useNewDevices>;
  desktop: boolean;
  client: ReturnType<typeof useWorkbench>["client"];
  logout: ReturnType<typeof useEnvironmentActions>["logout"];
  authorize: ReturnType<typeof useEnvironmentActions>["authorize"];
  approve: ReturnType<typeof useDeviceActions>["approve"];
  deny: ReturnType<typeof useDeviceActions>["deny"];
  confirm: ReturnType<typeof useDeviceActions>["confirm"];
  revoke: ReturnType<typeof useDeviceActions>["revoke"];
}) {
  return (
    <>
      {environment.isPending && (
        <div role="status" className="flex items-center gap-3">
          <Skeleton className="h-4 w-48" />
          <span className="sr-only">
            {local ? "Looking for local core…" : "Verifying this browser…"}
          </span>
        </div>
      )}
      {environment.offlineSnapshotAt !== undefined && (
        <Alert data-slot="offline-snapshot" role="status">
          <AlertDescription>Showing last known state. This snapshot is not live.</AlertDescription>
        </Alert>
      )}
      {update?.action === "update_daemon" && (!local || desktop) && (
        <Card asChild>
          <section aria-labelledby="update-computer-heading">
            <CardHeader>
              <CardTitle>
                <h1 id="update-computer-heading">Update this computer</h1>
              </CardTitle>
            </CardHeader>
            <CardContent>
              <p>
                On this computer, update Sigo Desktop. For a command-line installation, run{" "}
                <code>sigo update</code> and restart the Computer service. If the service still runs
                the old version, install the latest signed Sigo package locally and start the
                service again.
              </p>
            </CardContent>
          </section>
        </Card>
      )}
      {errorText && (
        <Alert variant="destructive">
          <AlertDescription>{errorText}</AlertDescription>
        </Alert>
      )}
      {!update && !localCore && environment.isError && !result && (
        <Card asChild>
          <section aria-labelledby="unavailable-heading">
            <CardHeader>
              <CardTitle>
                <h1 id="unavailable-heading">Could not reach this computer</h1>
              </CardTitle>
            </CardHeader>
            <CardContent>
              <Alert variant="destructive">
                <AlertDescription>
                  Make sure this computer is online, then try again.
                </AlertDescription>
              </Alert>
              <Button
                type="button"
                variant="primary"
                disabled={environment.isFetching}
                onClick={() => void environment.refetch()}
              >
                Retry
              </Button>
            </CardContent>
          </section>
        </Card>
      )}
      {result?.kind === "approval" && (
        <WaitingForApproval
          environmentName={result.environmentName}
          deviceName={(client.connection?.label() ?? browserDeviceLabel()).name}
          waiting={result.waiting}
          now={environment.dataUpdatedAt}
          cancelling={logout.isPending}
          onCancel={() => logout.mutate()}
        />
      )}
      {isTrusted && newDevices.data && (
        <ApprovalRequests
          requests={newDevices.data.approvals}
          now={newDevices.dataUpdatedAt}
          pending={approve.isPending || deny.isPending}
          failed={approve.isError || deny.isError}
          onApprove={(deviceId) => approve.mutate(deviceId)}
          onDeny={(deviceId) => deny.mutate(deviceId)}
        />
      )}
      {isTrusted && newDevices.data && (
        <NewDeviceNotices
          devices={newDevices.data.devices}
          pending={confirm.isPending || revoke.isPending}
          failed={confirm.isError || revoke.isError}
          onConfirm={(deviceId) => confirm.mutate(deviceId)}
          onRevoke={(deviceId) => revoke.mutate(deviceId)}
        />
      )}
      {!desktop && (result?.kind === "disconnected" || result?.kind === "refused") && (
        <Card asChild>
          <section aria-labelledby="remote-heading">
            <CardHeader>
              <CardTitle>
                <h1 id="remote-heading">
                  {result.kind === "disconnected"
                    ? "Signed out of this computer"
                    : result.reason === "approval_denied"
                      ? "Access denied"
                      : "Could not open this computer"}
                </h1>
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col items-start gap-3">
              {result.kind === "refused" && (
                <Alert variant="destructive">
                  <AlertDescription>{REFUSALS[result.reason]}</AlertDescription>
                </Alert>
              )}
              <Button
                type="button"
                variant="primary"
                disabled={authorize.isPending}
                onClick={() => authorize.mutate()}
              >
                Reconnect
              </Button>
              {/* Browser has no sidebar here: offer a link back to My computers. */}
              <Link
                to="/"
                className={cn(buttonVariants({ variant: "secondary" }), "text-fg! no-underline")}
              >
                Back to My computers
              </Link>
            </CardContent>
          </section>
        </Card>
      )}
      {result?.kind === "local_unauthorized" && (
        <Card asChild>
          <section aria-labelledby="local-owner-heading">
            <CardHeader>
              <CardTitle>
                <h1 id="local-owner-heading">Reopen local workbench</h1>
              </CardTitle>
            </CardHeader>
            <CardContent>
              <Alert>
                <AlertDescription>
                  This page&apos;s local credential is no longer valid. Run{" "}
                  {devInstance ? "pnpm dev:open" : "sigo open"} on this computer to open a fresh
                  URL.
                </AlertDescription>
              </Alert>
            </CardContent>
          </section>
        </Card>
      )}
    </>
  );
}

export function ComputerConnectionNotice({
  container,
  warning,
  localCoreLost,
  transportLost,
  anyCoreLost,
  environmentInterrupted,
  retrying,
  hasFrame,
  lastFrameAt,
  reconnect,
  interruptedPanes,
}: {
  container: HTMLElement | null | undefined;
  warning: boolean;
  localCoreLost: boolean;
  transportLost: boolean;
  anyCoreLost: boolean;
  environmentInterrupted: boolean;
  retrying: boolean;
  hasFrame: boolean;
  lastFrameAt: Parameters<typeof DesktopCoreLost>[0]["lastFrameAt"];
  reconnect: ReturnType<typeof useCoreReconnect>;
  interruptedPanes: ReadonlyMap<string, PaneInterruption>;
}) {
  const overlay = (
    <div className="workbench-core-lost-layer">
      {warning && localCoreLost ? (
        <DesktopCoreLost
          reconnect={reconnect.snapshot}
          retrying={retrying}
          hasFrame={hasFrame}
          lastFrameAt={lastFrameAt}
          onRetry={reconnect.retryNow}
        />
      ) : (
        <WorkbenchConnectionBanner
          warning={warning}
          scope={transportLost ? "client_transport" : anyCoreLost ? "local_core" : "pane_stream"}
          retrying={environmentInterrupted && retrying}
          onRetry={() => {
            if (environmentInterrupted) reconnect.retryNow();
            else for (const pane of interruptedPanes.values()) pane.retry();
          }}
        />
      )}
    </div>
  );
  return container ? createPortal(overlay, container) : overlay;
}
