import { Link } from "@tanstack/react-router";
import { useLayoutEffect } from "react";

import { Button, SettingsRow, SettingsSection, Skeleton } from "../../ui/index.ts";
import { computerLink } from "../environment/computer-links.ts";
import {
  EnvironmentContext,
  resolveEnvironmentSession,
  useEnvironmentContext,
} from "../environment/environment-context.ts";
import { isEnvironmentSignedOut } from "../environment/environment-projection.ts";
import { useEnvironment } from "../environment/use-environment.ts";
import { useAccountInbox } from "../inbox/account-inbox.ts";
import { useWebAccessState } from "../security/access-scopes.ts";
import { ApprovalPolicySwitch, ApprovalRequests } from "./approval-views.tsx";
import { DeviceList, NewDeviceNotices } from "./device-views.tsx";
import { useDeviceActions } from "./use-devices.ts";

/** Selecting a row can read an existing connection. Only opening the computer can ask for access. */
export function ComputerDevices({
  service,
  environmentId,
  name,
  cloud,
}: {
  service: URL;
  cloud: boolean;
  environmentId: string;
  name: string;
}) {
  const { inboxes, trusted } = useAccountInbox();
  const session = useWebAccessState(() => resolveEnvironmentSession({ service, environmentId }));
  const connected = inboxes.some(
    ({ computer, connected }) => computer.id === environmentId && connected,
  );
  const signedOut = session && isEnvironmentSignedOut(session.client);
  if (!session || signedOut || (!connected && !(cloud && trusted.includes(environmentId)))) {
    return <OpenComputer environmentId={environmentId} name={name} signedOut={!!signedOut} />;
  }
  return (
    <EnvironmentContext value={session}>
      <TrustedDevicesPage environmentId={environmentId} name={name} />
    </EnvironmentContext>
  );
}

function OpenComputer({
  environmentId,
  name,
  signedOut,
}: {
  environmentId: string;
  name: string;
  signedOut: boolean;
}) {
  return (
    <div className="flex flex-col items-start gap-2">
      {signedOut && (
        <p role="status" className="m-0 text-body">
          Signed out of {name}
        </p>
      )}
      <p className="m-0 text-label text-fg-subtle">Open this computer to manage its devices.</p>
      <Link {...computerLink(environmentId)} className="text-body text-fg">
        Open {name}
      </Link>
    </div>
  );
}

function TrustedDevicesPage({ name, environmentId }: { name: string; environmentId: string }) {
  const { client } = useEnvironmentContext();
  // Selection holds a silent call only for the lifetime of this page. It never requests approval.
  useLayoutEffect(() => client.retainCalls?.(), [client]);
  const { environment, logout } = useEnvironment("devices");
  const { confirm, revoke, approve, deny, policy } = useDeviceActions();
  if (logout.isPending || environment.isPending) return <Skeleton className="h-15.5 w-full" />;
  if (logout.isSuccess || environment.data?.kind === "disconnected")
    return <OpenComputer environmentId={environmentId} name={name} signedOut />;
  if (environment.data?.kind === "approval" || environment.data?.kind === "refused")
    return <OpenComputer environmentId={environmentId} name={name} signedOut={false} />;
  if (environment.isError || environment.data?.kind !== "devices")
    return (
      <SettingsRow
        role="alert"
        label={`Couldn't read devices on ${name}`}
        description="Check your connection, then try again"
      >
        <Button
          type="button"
          variant="secondary"
          size="small"
          onClick={() => void environment.refetch()}
        >
          Try again
        </Button>
      </SettingsRow>
    );

  const { devices } = environment.data;
  const now = environment.dataUpdatedAt;
  const unconfirmed = devices.devices.filter(
    ({ id, confirmed }) => id !== devices.currentDeviceId && !confirmed,
  );
  return (
    <>
      <ApprovalRequests
        requests={devices.approvals}
        pending={approve.isPending || deny.isPending}
        failed={approve.isError || deny.isError}
        onApprove={(request) => approve.mutate(request)}
        onDeny={(request) => deny.mutate(request)}
      />
      <NewDeviceNotices
        devices={unconfirmed}
        pending={confirm.isPending || revoke.isPending}
        failed={confirm.isError}
        onConfirm={(deviceId) => confirm.mutate(deviceId)}
        onRevoke={(deviceId) => revoke.mutate(deviceId)}
      />
      <SettingsSection
        title="Phones and browsers"
        className="gap-0.5 [&_h2]:text-label [&_h2]:font-normal [&_h2]:text-fg-subtle"
      >
        <DeviceList
          devices={devices}
          now={now}
          pending={revoke.isPending}
          failed={revoke.isError}
          onRevoke={(deviceId) => revoke.mutate(deviceId)}
        />
      </SettingsSection>
      <ApprovalPolicySwitch
        policy={devices.policy}
        pending={policy.isPending}
        failed={policy.isError}
        onChange={(next) => policy.mutate(next)}
      />
      <SettingsRow
        label={`Sign out of ${name}`}
        description="This browser asks again the next time."
        className="border-0"
      >
        <Button type="button" variant="ghost" size="small" onClick={() => logout.mutate()}>
          Sign out
        </Button>
      </SettingsRow>
    </>
  );
}
