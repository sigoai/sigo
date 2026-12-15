import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { use } from "react";

import {
  Alert,
  AlertDescription,
  Button,
  SettingsGroup,
  SettingsSection,
  Skeleton,
} from "../../ui/index.ts";
import { signOut } from "../account/account-api.ts";
import { accountSessionQuery } from "../account/account-session.ts";
import { leaveApp } from "../account/page-location.ts";
import { serviceHome } from "../account/service-choice.ts";
import { ApprovalPolicySwitch, ApprovalRequests } from "../devices/approval-views.tsx";
import { DesktopDevices } from "../devices/desktop-devices.tsx";
import { DeviceList, NewDeviceNotices } from "../devices/device-views.tsx";
import { useDeviceActions, useNewDevices } from "../devices/use-devices.ts";
import { LocalAccountLink } from "../environment/local-account-link.tsx";
import { useEnvironment } from "../environment/use-environment.ts";
import { WorkbenchContext } from "../workbench/workbench-context.ts";
import { closeSettingsLink } from "./settings-links.ts";

// "Account and devices" section of the Web settings dialog: combines account name and sign-out here along with this computer's devices and approval toggle.
// Shares data with desktop (account service + environment Access); actions mutate only the environment and account without going through another client.

function AccountSection({ service }: { service: URL }) {
  const account = useQuery(accountSessionQuery(service));
  const leave = useMutation({
    mutationFn: () => signOut(service),
    onSuccess: () => leaveApp(serviceHome(service)),
  });
  if (account.isPending) return <Skeleton className="h-10 w-full" />;
  if (account.isError)
    return (
      <div className="flex flex-col items-start gap-2">
        <Alert variant="destructive">
          <AlertDescription>
            Could not load account. Check your network and try again.
          </AlertDescription>
        </Alert>
        <Button type="button" variant="secondary" onClick={() => void account.refetch()}>
          Retry
        </Button>
      </div>
    );
  const session = account.data;
  if (!session)
    return (
      <Alert>
        <AlertDescription>
          Account session expired. Return to <a href={serviceHome(service)}>My computers</a> to sign
          in again.
        </AlertDescription>
      </Alert>
    );
  return (
    <section aria-label="Account" className="flex flex-col gap-2">
      <SettingsGroup className="flex-row flex-wrap items-center gap-3.5 p-panel-p">
        <span
          aria-hidden="true"
          className="grid size-10 flex-none place-items-center rounded-capsule bg-fill-strong text-title font-semibold text-fg"
        >
          {session.user.name.slice(0, 1).toUpperCase()}
        </span>
        <span className="flex min-w-50 flex-1 flex-col gap-0.5">
          <span className="text-title font-semibold">{session.user.name}</span>
          <span className="text-body-sm text-fg-muted">
            {session.user.email} · end-to-end encrypted
          </span>
        </span>
        <a href={serviceHome(service)} className="text-body-sm text-fg-muted hover:text-fg">
          My computers
        </a>
        <Button
          type="button"
          variant="secondary"
          size="small"
          loading={leave.isPending}
          onClick={() => leave.mutate()}
        >
          Sign out
        </Button>
      </SettingsGroup>
      {leave.isError && (
        <Alert variant="destructive">
          <AlertDescription>Failed to sign out. Please try again.</AlertDescription>
        </Alert>
      )}
    </section>
  );
}

function ComputerSection() {
  const { environment, authorize, logout } = useEnvironment("devices");
  const navigate = useNavigate();
  const { confirm, revoke, approve, deny, policy } = useDeviceActions();
  const result = environment.data;
  const notices = useNewDevices(result?.kind === "devices");
  if (environment.isPending) return <Skeleton className="h-15.5 w-full" />;
  if (result?.kind === "devices")
    return (
      <div className="flex flex-col gap-3">
        {notices.data && (
          <ApprovalRequests
            requests={notices.data.approvals}
            now={notices.dataUpdatedAt}
            pending={approve.isPending || deny.isPending}
            failed={approve.isError || deny.isError}
            onApprove={(deviceId) => approve.mutate(deviceId)}
            onDeny={(deviceId) => deny.mutate(deviceId)}
          />
        )}
        {notices.data && (
          <NewDeviceNotices
            devices={notices.data.devices}
            pending={confirm.isPending || revoke.isPending}
            failed={confirm.isError || revoke.isError}
            onConfirm={(deviceId) => confirm.mutate(deviceId)}
            onRevoke={(deviceId) => revoke.mutate(deviceId)}
          />
        )}
        <DeviceList
          devices={result.devices}
          now={environment.dataUpdatedAt}
          pending={revoke.isPending}
          failed={revoke.isError}
          onRevoke={(deviceId) => revoke.mutate(deviceId)}
        />
        <ApprovalPolicySwitch
          policy={result.devices.policy}
          pending={policy.isPending}
          failed={policy.isError}
          onChange={(next) => policy.mutate(next)}
        />
        <Button
          type="button"
          variant="secondary"
          size="small"
          className="self-start"
          loading={logout.isPending}
          // After signing out, the workbench shows the signed-out reconnect state; close settings.
          onClick={() => {
            void logout
              .mutateAsync()
              .catch(() => undefined)
              .then(() => navigate(closeSettingsLink()));
          }}
        >
          Sign out of this computer
        </Button>
      </div>
    );
  if (result?.kind === "approval")
    return (
      <Alert>
        <AlertDescription>
          This computer is waiting for approval. Open Account and devices on the computer and match
          this device's verification code to approve.
        </AlertDescription>
      </Alert>
    );
  if (result?.kind === "refused")
    return (
      <Alert variant="destructive">
        <AlertDescription>
          {result.reason === "approval_denied"
            ? "The computer denied this browser's access request."
            : "Can't open this computer: it is not on your account or has been unlinked."}
        </AlertDescription>
      </Alert>
    );
  if (environment.isError)
    return (
      <div className="flex flex-col items-start gap-2">
        <Alert variant="destructive">
          <AlertDescription>
            Could not reach this computer. Check that its service and core are running, then try
            again.
          </AlertDescription>
        </Alert>
        <Button type="button" variant="secondary" onClick={() => void environment.refetch()}>
          Retry
        </Button>
      </div>
    );
  if (logout.isPending || logout.isSuccess) return null;
  return (
    <div className="flex flex-col items-start gap-2">
      <h2 className="m-0 text-title font-semibold">Signed out of this computer</h2>
      <Button
        type="button"
        variant="primary"
        loading={authorize.isPending}
        onClick={() => authorize.mutate()}
      >
        Reconnect
      </Button>
    </div>
  );
}

/**
 * "This computer" section: a local workbench opens the local computer (Local owner), linking it to an Account here (SIGO-163) and managing
 * allowed devices and "Add phone" like desktop (SIGO-166). A computer opened via Relay manages its devices as a Trusted device.
 */
function ThisComputer({ service }: { service: URL }) {
  const local = use(WorkbenchContext)?.client.target.via === "local";
  if (!local) return <ComputerSection />;
  return (
    <>
      <LocalAccountLink service={service} />
      <DesktopDevices />
    </>
  );
}

/** "Account and devices" section of the Web settings dialog: Account, local devices, and approval toggle (settings only open inside the workbench, so there is always a computer). */
export function WebSettingsAccount({ service }: { service: URL }) {
  return (
    <>
      <AccountSection service={service} />
      <SettingsSection title="This computer">
        <ThisComputer service={service} />
      </SettingsSection>
    </>
  );
}
