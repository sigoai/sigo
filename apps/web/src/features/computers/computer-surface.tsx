import { tabLabel, type TerminalDirectory } from "@sigo/terminals/contract";
import { Link, Outlet, useSearch } from "@tanstack/react-router";
import { useState } from "react";

import { Button } from "../../ui/index.ts";
import { useNow } from "../../ui/lib/clock.tsx";
import { ApprovalBanner, WaitingForApproval } from "../devices/approval-views.tsx";
import { useDeviceActions, useNewDevices } from "../devices/use-devices.ts";
import { terminalRouteLink } from "../environment/computer-links.ts";
import { browserDeviceLabel } from "../environment/device-label.ts";
import { useEnvironmentContext } from "../environment/environment-context.ts";
import type { RemoteRefusal } from "../environment/remote-refusal.ts";
import { useEnvironment } from "../environment/use-environment.ts";
import { ExplainersView } from "../explainers/explainers-view.tsx";
import { linkedWorkspaceResource } from "../workspaces/workspaces-links.ts";
import { WorkspacesView } from "../workspaces/workspaces-view.tsx";

function refusalCopy(reason: RemoteRefusal): {
  heading: string;
  detail: string;
  canRetry: boolean;
} {
  switch (reason) {
    case "device_revoked":
      return {
        heading: "Device access revoked",
        detail:
          "This browser was revoked on this computer. Restore it on the computer before reconnecting.",
        canRetry: true,
      };
    case "approval_denied":
      return {
        heading: "Access request denied",
        detail:
          "If that was a mistake, restore this browser in a terminal on the computer: find it with “sigo device list”, then run “sigo device restore <device>”. After that, reconnect to ask again.",
        canRetry: true,
      };
    case "not_in_account":
      return {
        heading: "Computer not available",
        detail: "This computer is no longer linked to your account.",
        canRetry: false,
      };
    case "grant_rejected":
      return {
        heading: "Could not authorize this browser",
        detail: "The computer rejected the sign-in grant. Try reconnecting.",
        canRetry: true,
      };
  }
}

/**
 * Group A Computer route body (`/computers/$environmentId/*`, ADR-0087 §6):
 * Maintains the Relay Secure Channel connection, surfaces device approval / revocation / sign-out
 * screens, renders live approval banners for Trusted devices, and hosts Bots / Workspaces / Explainers.
 * One live terminal opens in the child route; Spaces and the Files rail are not here yet.
 */
export function ComputerRouteBody() {
  const { environmentId } = useEnvironmentContext();
  const search = useSearch({ strict: false });
  const { environment: envQuery, authorize, logout } = useEnvironment("terminals");

  const [cancelledFor, setCancelledFor] = useState<string>();
  const requestCancelled = cancelledFor === environmentId;

  const state = envQuery.data;
  const connected = state?.kind === "directory";
  const newDevices = useNewDevices(connected);
  const deviceActions = useDeviceActions();
  const approvals = newDevices.data?.approvals ?? [];
  const now = useNow(approvals.length > 0 || state?.kind === "approval");

  if (search.explainers) {
    return (
      <div className="workbench-cover">
        <ExplainersView requested={search.explainers} followUpId={search.followUp} standalone />
      </div>
    );
  }

  if (search.workspaces) {
    return (
      <WorkspacesView
        requested={search.workspaces}
        settings={search.workspaceSettings}
        resource={linkedWorkspaceResource(search)}
        tab={search.tab}
        sharedExplainer={search.sharedExplainer}
        taskLabel={search.taskLabel}
        taskStatus={search.taskStatus}
      />
    );
  }

  if (state?.kind === "disconnected") {
    const heading = requestCancelled ? "Request cancelled" : "Signed out of this computer";
    return (
      <section
        aria-label={heading}
        className="workbench-cover items-center justify-center p-8 text-center"
      >
        <div className="flex max-w-md flex-col items-center gap-4">
          <h1 className="m-0 text-headline font-semibold text-fg">{heading}</h1>
          <p className="m-0 text-body text-fg-muted">
            {requestCancelled
              ? "This browser still needs approval to open this computer."
              : "Reconnect using this browser's trusted device key."}
          </p>
          <Button
            type="button"
            variant="primary"
            disabled={authorize.isPending}
            onClick={() =>
              authorize.mutate(undefined, { onSuccess: () => setCancelledFor(undefined) })
            }
          >
            {requestCancelled ? "Ask again" : "Reconnect"}
          </Button>
          {requestCancelled && (
            <Link
              to="/"
              search={{}}
              className="text-body text-fg-muted no-underline hover:underline"
            >
              Back to My computers
            </Link>
          )}
        </div>
      </section>
    );
  }

  if (state?.kind === "refused") {
    const copy = refusalCopy(state.reason);
    return (
      <section
        aria-label={copy.heading}
        className="workbench-cover items-center justify-center p-8 text-center"
      >
        <div className="flex max-w-md flex-col items-center gap-4">
          <h1 className="m-0 text-headline font-semibold text-fg">{copy.heading}</h1>
          <p className="m-0 text-body text-fg-muted">{copy.detail}</p>
          <div className="flex items-center gap-2">
            {copy.canRetry && (
              <Button
                type="button"
                variant="primary"
                disabled={authorize.isPending}
                onClick={() => authorize.mutate()}
              >
                Reconnect
              </Button>
            )}
            <Link
              to="/"
              search={{}}
              className="text-body text-fg-muted no-underline hover:underline"
            >
              Back to My computers
            </Link>
          </div>
        </div>
      </section>
    );
  }

  if (state?.kind === "approval") {
    return (
      <div className="workbench-cover overflow-y-auto px-6">
        <WaitingForApproval
          environmentName={state.environmentName}
          deviceName={browserDeviceLabel().name}
          waiting={state.waiting}
          now={now}
          cancelling={logout.isPending}
          interrupted={envQuery.isError}
          onCancel={() => {
            setCancelledFor(environmentId);
            logout.mutate();
          }}
        />
      </div>
    );
  }

  return (
    <div
      data-slot="computer-surface"
      data-environment-id={environmentId}
      data-connected={connected ? "true" : "false"}
      className="relative col-span-full row-span-full flex min-h-0 min-w-0 flex-col bg-surface-ground"
    >
      {approvals.length > 0 && (
        <div className="flex flex-none flex-col gap-1 border-b border-line-hair bg-surface-card px-3 py-1">
          {approvals.map((request) => (
            <ApprovalBanner
              key={request.deviceId}
              request={request}
              now={now}
              pending={deviceActions.approve.isPending || deviceActions.deny.isPending}
              onApprove={(deviceId) => deviceActions.approve.mutate(deviceId)}
              onDeny={(deviceId) => deviceActions.deny.mutate(deviceId)}
            />
          ))}
        </div>
      )}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <Outlet />
      </div>
    </div>
  );
}

/** The computer's running terminals, each opening its live screen in this browser. */
function TerminalList({ directory }: { directory: TerminalDirectory }) {
  const { environmentId } = useEnvironmentContext();
  const terminals = directory.cores.flatMap((core) =>
    core.terminals
      .filter(({ state }) => state === "live")
      .map(({ terminalId }) => ({
        reference: { environmentId, coreId: core.coreId, terminalId },
        label: tabLabel({ panes: [terminalId] }, core.terminals),
        place: core.machine?.name,
      })),
  );
  if (terminals.length === 0)
    return <p className="m-0 text-body text-fg-muted">No terminals are running.</p>;
  return (
    <ul
      aria-label="Terminals"
      className="ring-hairline m-0 flex w-full max-w-md list-none flex-col overflow-hidden rounded-card bg-surface-card p-0 text-left shadow-rest ring-line-hair"
    >
      {terminals.map(({ reference, label, place }) => (
        <li
          key={JSON.stringify(reference)}
          className="not-first:border-t not-first:border-line-hair"
        >
          <Link
            {...terminalRouteLink(reference)}
            className="flex items-center gap-3 px-4 py-2.5 text-body text-fg! no-underline hover:bg-fill-hover"
          >
            <span className="min-w-0 flex-1 truncate font-medium">{label}</span>
            <span className="min-w-0 truncate text-label text-fg-subtle">
              {place ? `${place} · ${reference.terminalId}` : reference.terminalId}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** Index view at `/computers/$environmentId` when no Bot is selected. */
export function ComputerIndexView() {
  const { environmentId } = useEnvironmentContext();
  const { environment } = useEnvironment("terminals");
  return (
    <section
      aria-label="Computer overview"
      data-slot="computer-overview"
      className="flex min-h-0 flex-1 flex-col items-center gap-4 overflow-y-auto p-8 text-center"
    >
      <h1 className="m-0 text-headline font-semibold text-fg">Computer connected</h1>
      <p className="m-0 max-w-md text-body text-fg-muted">
        Open a terminal to watch it live, select or create a Bot in the sidebar, or open Workspaces
        and Settings. To type in a terminal, use the Sigo Desktop or Mobile app.
      </p>
      {environment.data?.kind === "directory" && (
        <TerminalList directory={environment.data.directory} />
      )}
      <a
        href={`sigo://workbench/computers/${encodeURIComponent(environmentId)}`}
        className="text-body font-medium text-accent no-underline hover:underline"
      >
        Open in Desktop →
      </a>
    </section>
  );
}
