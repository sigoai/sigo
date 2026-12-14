import {
  Alert,
  AlertDescription,
  Button,
  SettingsGroup,
  SettingsSection,
  Skeleton,
} from "../../ui/index.ts";
import { ApprovalBanner, ApprovalPolicyRow } from "./approval-views.tsx";
import { AddPhoneButton } from "./desktop-add-phone.tsx";
import { DeviceRow, NewDeviceBanner } from "./device-views.tsx";
import { useOwnerDeviceAction, useOwnerDevices } from "./owner-devices.ts";
import { RevokedDevices } from "./revoked-devices.tsx";

// Local owner's "Devices that can access this computer": devices section from DeskDevices, shared between
// Desktop and local browser. Data and actions write locally to the environment via Host daemon `/api/access/*`;
// banners, device rows, revoked devices, and the "New-device approval" toggle live in one card.

/** Devices section in settings. */
export function DesktopDevices() {
  const devices = useOwnerDevices();
  const act = useOwnerDeviceAction();
  const data = devices.data;
  const unconfirmed = data?.devices.filter(({ confirmed }) => !confirmed) ?? [];
  return (
    <SettingsSection title="Devices that can access this computer" actions={<AddPhoneButton />}>
      {act.isError && (
        <Alert variant="destructive">
          <AlertDescription>
            Action did not complete. The device or request may have changed—check the updated list
            and try again.
          </AlertDescription>
        </Alert>
      )}
      {devices.isPending && <Skeleton className="h-15.5 w-full" />}
      {!data && devices.isError && (
        <div className="flex flex-col items-start gap-2">
          <Alert variant="destructive">
            <AlertDescription>
              Could not read local devices: Sigo's background service did not respond.
            </AlertDescription>
          </Alert>
          <Button type="button" variant="secondary" onClick={() => void devices.refetch()}>
            Retry
          </Button>
        </div>
      )}
      {data && (
        <SettingsGroup className="text-body">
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
              onApprove={(deviceId) => act.mutate({ action: "approve", deviceId })}
              onDeny={(deviceId) => act.mutate({ action: "deny", deviceId })}
            />
          ))}
          {data.devices.length === 0 ? (
            <p className="m-0 px-panel-p py-3 text-fg-muted not-first:ml-panel-p not-first:border-t not-first:border-line-hair not-first:pl-0">
              No devices can access this computer yet. Phones or browsers signed in to the same
              account will appear here after opening this computer.
            </p>
          ) : (
            <div
              role="list"
              className="not-first:[&>[data-slot=settings-row]:first-child]:ml-panel-p not-first:[&>[data-slot=settings-row]:first-child]:border-t not-first:[&>[data-slot=settings-row]:first-child]:border-line-hair not-first:[&>[data-slot=settings-row]:first-child]:pl-0"
            >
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
