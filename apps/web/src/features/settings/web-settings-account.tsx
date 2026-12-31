import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";

import {
  Alert,
  AlertDescription,
  Button,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
  Skeleton,
} from "../../ui/index.ts";
import { accountSessionQuery, signedOutState } from "../account/account-session.ts";
import { isOfficial, serviceHome } from "../account/service-choice.ts";
import { useSignOut } from "../account/sign-out.ts";
import { ComputersSettings } from "../computers/computers-settings.tsx";
import { ApprovalPolicySwitch, ApprovalRequests } from "../devices/approval-views.tsx";
import { DesktopDevices } from "../devices/desktop-devices.tsx";
import { DeviceList, NewDeviceNotices, NOTICES_BLEED_CLASS } from "../devices/device-views.tsx";
import { useDeviceActions, useNewDevices } from "../devices/use-devices.ts";
import { useOptionalEnvironmentContext } from "../environment/environment-context.ts";
import { useEnvironment } from "../environment/use-environment.ts";
import { AccountCard } from "./account-card.tsx";
import { closeSettingsLink } from "./settings-links.ts";
import { SignInMethodsLink } from "./sign-in-methods.tsx";

// "Account and devices" section of the Web settings dialog (DeskDevices web states, decisions 0164 and 0165): Account,
// then the computers of the account, then "Devices that can access this computer" laid out like desktop. Shares data with desktop (account service +
// environment Access); actions mutate only the environment and account without going through another client.

function AccountBody({ service }: { service: URL }) {
  const account = useQuery(accountSessionQuery(service));
  const navigate = useNavigate();
  const leave = useSignOut(service, (unreached) => {
    return navigate({ to: "/login", state: signedOutState(unreached) });
  });
  if (account.isPending) return <Skeleton className="h-10 w-full" />;
  if (account.isError)
    return (
      <SettingsGroup role="alert">
        <SettingsRow
          label={<span className="text-danger">Couldn't load your account</span>}
          description="Check your network, then try again"
        >
          <Button
            type="button"
            variant="secondary"
            size="small"
            onClick={() => void account.refetch()}
          >
            Try again
          </Button>
        </SettingsRow>
      </SettingsGroup>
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
    <>
      <AccountCard
        name={session.user.name}
        detail={`${session.user.email ? session.user.email + " · " : ""}${isOfficial(service) ? "official server" : service.host} · end-to-end encrypted`}
      >
        <a
          href={serviceHome(service)}
          className="text-label font-medium text-fg-muted hover:text-fg"
        >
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
      </AccountCard>
      {leave.isError && (
        <Alert variant="destructive">
          <AlertDescription>Couldn't sign out. Try again</AlertDescription>
        </Alert>
      )}
    </>
  );
}

/** Devices of a computer opened through the relay, managed as a Trusted device. */
function RelayDevices() {
  const { environment, authorize, logout } = useEnvironment("devices");
  const navigate = useNavigate();
  const { confirm, revoke, approve, deny, policy } = useDeviceActions();
  const result = environment.data;
  const notices = useNewDevices(result?.kind === "devices");
  if (environment.isPending) return <Skeleton className="h-15.5 w-full" />;
  if (result?.kind === "devices")
    return (
      <SettingsSection title="Devices that can access this computer">
        {notices.data && (
          <ApprovalRequests
            className={NOTICES_BLEED_CLASS}
            requests={notices.data.approvals}
            now={notices.dataUpdatedAt}
            pending={approve.isPending || deny.isPending}
            failed={approve.isError || deny.isError}
            onApprove={(request) => approve.mutate(request)}
            onDeny={(request) => deny.mutate(request)}
          />
        )}
        {notices.data && (
          <NewDeviceNotices
            className={NOTICES_BLEED_CLASS}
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
          className="mt-3.5 self-start"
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
      </SettingsSection>
    );
  if (logout.isPending || logout.isSuccess) return null;
  return (
    <SettingsSection title="This computer">
      <RelayComputerState environment={environment} authorize={authorize} />
    </SettingsSection>
  );
}

/** What stands between this browser and the computer's devices: approval, refusal, an error, or signed out. */
function RelayComputerState({
  environment,
  authorize,
}: Pick<ReturnType<typeof useEnvironment>, "environment" | "authorize">) {
  const result = environment.data;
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
      <SettingsGroup role="alert">
        <SettingsRow
          label={<span className="text-danger">Couldn't reach this computer</span>}
          description="Check that its service and core are running, then try again"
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
      </SettingsGroup>
    );
  return (
    <div className="flex flex-col items-start gap-2">
      <h3 className="m-0 text-title font-semibold">Signed out of this computer</h3>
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
 * A browser can open account settings on its own or manage devices for the current computer.
 */
export function WebSettingsAccount({ service }: { service: URL }) {
  const environment = useOptionalEnvironmentContext();
  return (
    <>
      <SettingsSection title="Account">
        <AccountBody service={service} />
        <SignInMethodsLink service={service} />
      </SettingsSection>
      <ComputersSettings service={service} />
      {environment?.client.target.via === "local" && <DesktopDevices />}
      {environment?.client.target.via === "relay" && <RelayDevices />}
    </>
  );
}
