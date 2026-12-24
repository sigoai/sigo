import {
  Alert,
  AlertDescription,
  Button,
  cn,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
  Skeleton,
} from "../../ui/index.ts";
import { ApprovalBanner, ApprovalPolicyRow } from "./approval-views.tsx";
import { AddPhoneButton } from "./desktop-add-phone.tsx";
import { DeviceRow, NewDeviceBanner, NOTICES_BLEED_CLASS } from "./device-views.tsx";
import { useOwnerDeviceAction, useOwnerDevices } from "./owner-devices.ts";
import { RevokedDevices } from "./revoked-devices.tsx";

// Local owner's "Devices that can access this computer": devices section from DeskDevices, shared between
// Desktop and local browser. Data and actions write locally to the environment through `OwnerAccessService`.
// Notices sit above the rows and bleed by their padding; device rows and revoked devices share one group; "Ask before
// a new device connects" is a setting, so it gets its own group under the list (decisions 0143, 0165).

/** Devices section in settings. */
export function DesktopDevices() {
  const devices = useOwnerDevices();
  const act = useOwnerDeviceAction();
  const data = devices.data;
  const unconfirmed = data?.devices.filter(({ confirmed }) => !confirmed) ?? [];
  const notices = unconfirmed.length + (data?.approvals.length ?? 0) > 0;
  return (
    <SettingsSection title="Devices that can access this computer" actions={<AddPhoneButton />}>
      {act.isError && (
        <Alert variant="destructive">
          <AlertDescription>
            That didn't go through. The device or request may have changed, so check the list and
            try again
          </AlertDescription>
        </Alert>
      )}
      {devices.isPending && <Skeleton className="h-15.5 w-full" />}
      {!data && devices.isError && (
        <SettingsGroup role="alert">
          <SettingsRow
            label={<span className="text-danger">Couldn't read this computer's devices</span>}
            description="Sigo's background service didn't respond"
          >
            <Button
              type="button"
              variant="secondary"
              size="small"
              onClick={() => void devices.refetch()}
            >
              Try again
            </Button>
          </SettingsRow>
        </SettingsGroup>
      )}
      {data && notices && (
        <div className={cn("flex flex-col gap-2", NOTICES_BLEED_CLASS)}>
          {unconfirmed.map((device) => (
            <NewDeviceBanner
              key={device.id}
              device={device}
              pending={act.isPending}
              onConfirm={(deviceId) => act.mutate({ action: "confirm", deviceId })}
              onRevoke={(deviceId) => act.mutate({ action: "revoke", deviceId })}
            />
          ))}
          {data.approvals.map((request) => (
            <ApprovalBanner
              key={request.deviceId}
              request={request}
              now={devices.dataUpdatedAt}
              pending={act.isPending}
              onApprove={({ deviceId, code, expiresAt }) =>
                act.mutate({ action: "approve", deviceId, approval: { code, expiresAt } })
              }
              onDeny={({ deviceId }) => act.mutate({ action: "deny", deviceId })}
            />
          ))}
        </div>
      )}
      {data && (
        <SettingsGroup className="text-body">
          {data.devices.length === 0 ? (
            <SettingsRow
              label={
                <span className="text-label text-fg-subtle">
                  No devices can access this computer yet. Phones and browsers signed in to your
                  account show up here once they open it
                </span>
              }
            />
          ) : (
            <div role="list" aria-label="Devices" className="flex flex-col">
              {data.devices.map((device) => (
                <DeviceRow
                  key={device.id}
                  device={device}
                  current={false}
                  now={devices.dataUpdatedAt}
                  pending={act.isPending}
                  onRevoke={(deviceId) => act.mutate({ action: "revoke", deviceId })}
                />
              ))}
            </div>
          )}
          <RevokedDevices
            devices={data.revoked}
            pending={act.isPending}
            onRestore={(deviceId) => act.mutate({ action: "restore", deviceId })}
          />
        </SettingsGroup>
      )}
      {data && (
        <SettingsGroup className="mt-3.5">
          <ApprovalPolicyRow
            policy={data.policy}
            pending={act.isPending}
            onChange={(policy) => act.mutate({ action: "policy", policy })}
          />
        </SettingsGroup>
      )}
    </SettingsSection>
  );
}

/** Accessible pending device notice phrase shared between footer and Settings nav badges. */
export function formatPendingDeviceNotices(count: number): string {
  return `${count} pending ${count === 1 ? "device notice" : "device notices"}`;
}

/** Pending device notice count (unconfirmed new devices + approval requests) shown on the workbench Settings entry and Settings Account card; 0 when disconnected from local environment. */
export function useDeviceNoticeCount() {
  const data = useOwnerDevices().data;
  if (!data) return 0;
  return data.approvals.length + data.devices.filter(({ confirmed }) => !confirmed).length;
}
