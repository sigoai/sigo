import { Link, Outlet, useLocation, useSearch } from "@tanstack/react-router";
import { useLayoutEffect, useState } from "react";

import { Button } from "../../ui/index.ts";
import { useNow } from "../../ui/lib/clock.tsx";
import { ApprovalBanner, WaitingForApproval } from "../devices/approval-views.tsx";
import { useDeviceActions, useNewDevices } from "../devices/use-devices.ts";
import { browserDeviceLabel } from "../environment/device-label.ts";
import { useEnvironmentContext } from "../environment/environment-context.ts";
import type { RemoteRefusal } from "../environment/remote-refusal.ts";
import { useEnvironment } from "../environment/use-environment.ts";
import { ExplainersView } from "../explainers/explainers-view.tsx";
import { useAccountInbox } from "../inbox/account-inbox.ts";
import { useRestoredFallback } from "../shell/restore-location.ts";
import { linkedWorkspaceResource } from "../workspaces/workspaces-links.ts";
import { WorkspacesView } from "../workspaces/workspaces-view.tsx";
import { ComputerNotInAccount } from "./computer-not-in-account.tsx";
import { HomeLink, PlaceUnavailable } from "./place-unavailable.tsx";

function refusalCopy(reason: Exclude<RemoteRefusal, "not_in_account">): {
  heading: string;
  detail: string;
} {
  switch (reason) {
    case "device_revoked":
      return {
        heading: "Device access revoked",
        detail:
          "This browser was revoked on this computer. Restore it on the computer before reconnecting.",
      };
    case "approval_denied":
      return {
        heading: "Access request denied",
        detail:
          "If that was a mistake, restore this browser in a terminal on the computer: find it with “sigo device list”, then run “sigo device restore <device>”. After that, reconnect to ask again.",
      };
    case "grant_rejected":
      return {
        heading: "Could not authorize this browser",
        detail: "The computer rejected the sign-in grant. Try reconnecting.",
      };
  }
}

/**
 * Computer route body (`/computers/$environmentId/*`):
 * Maintains the Relay Secure Channel connection, surfaces device approval / revocation / sign-out
 * screens, renders live approval banners for Trusted devices, and hosts Bots / Workspaces / Explainers.
 * The computer's own page, one terminal or one Bot opens in the child route.
 */
export function ComputerRouteBody() {
  const { client, environmentId, service } = useEnvironmentContext();
  const search = useSearch({ strict: false });
  const covered = Boolean(search.explainers || search.workspaces);
  const silent = useLocation({
    select: ({ state }) => state.restored === true || state.silent === true,
  });
  const { inboxes } = useAccountInbox();
  const refused = inboxes.find(({ computer }) => computer.id === environmentId)?.refused;
  useRestoredFallback(!covered && refused === "approval" ? "gone" : undefined);
  // Opening the computer is what may ask it for approval; a page over it does not (ADR-0098).
  // Before the subscriptions of this page start, so that they use the same connection.
  useLayoutEffect(() => {
    if (covered) return;
    // Returning to a remembered address can use an existing key, but never enroll a device.
    return silent ? client.retainCalls?.() : client.retainRoute?.();
  }, [client, covered, silent]);
  const { environment: envQuery, authorize, logout } = useEnvironment("terminals", !covered);

  const [cancelledFor, setCancelledFor] = useState<string>();
  const requestCancelled = cancelledFor === environmentId;

  const state = envQuery.data;
  const connected =
    !covered &&
    state?.kind === "directory" &&
    !envQuery.isError &&
    envQuery.offlineSnapshotAt === undefined;
  const newDevices = useNewDevices(connected);
  const deviceActions = useDeviceActions();
  const approvals = connected ? (newDevices.data?.approvals ?? []) : [];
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
        taskView={search.taskView}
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
    if (state.reason === "not_in_account")
      return service && <ComputerNotInAccount service={service} />;
    const { heading, detail } = refusalCopy(state.reason);
    return (
      <PlaceUnavailable heading={heading} detail={detail}>
        <Button
          type="button"
          variant="primary"
          disabled={authorize.isPending}
          onClick={() => authorize.mutate()}
        >
          Reconnect
        </Button>
        <HomeLink />
      </PlaceUnavailable>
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
              onApprove={(request) => deviceActions.approve.mutate(request)}
              onDeny={(request) => deviceActions.deny.mutate(request)}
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
