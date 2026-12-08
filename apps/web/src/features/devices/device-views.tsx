import type { DeviceKind, TrustedDevice, TrustedDevices } from "@sigo/access/contract";

import {
  Alert,
  AlertDescription,
  Button,
  cn,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
} from "../../ui/index.ts";
import { LaptopIcon } from "../account/account-chrome.tsx";

// Device list and "new device connected" notices, matching the "Devices that can access this computer" section of DeskDevices.

export const KIND_LABELS: Record<DeviceKind, string> = {
  phone: "Phone",
  tablet: "Tablet",
  computer: "Computer",
  browser: "Browser",
};

function PhoneIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      aria-hidden="true"
    >
      <rect x="4.5" y="1.5" width="7" height="13" rx="1.6" />
      <path d="M7 12.5h2" />
    </svg>
  );
}

function BrowserIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="6" />
      <path d="M2 8h12M8 2c2 2 2 10 0 12M8 2c-2 2-2 10 0 12" />
    </svg>
  );
}

export function DeviceIcon({ kind }: { kind: DeviceKind | null }) {
  if (kind === "browser") return <BrowserIcon />;
  if (kind === "computer") return <LaptopIcon size={16} />;
  return <PhoneIcon />;
}

function day(at: number) {
  return new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function ago(at: number, now: number) {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 2) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function deviceName(device: TrustedDevice) {
  return device.name ?? "Unnamed device";
}

function describe(device: TrustedDevice, now: number) {
  const kind = device.kind ? KIND_LABELS[device.kind] : "Device";
  const via = device.addedVia === "ticket" ? "QR code added" : "Account sign-in";
  return {
    meta: `${kind} · ${via}${device.addedAt === null ? "" : ` · ${day(device.addedAt)}`}`,
    activity: device.online
      ? "Online"
      : device.lastActiveAt === null
        ? "Never active"
        : ago(device.lastActiveAt, now),
  };
}

export function DeviceRow({
  device,
  current,
  now,
  pending,
  onRevoke,
}: {
  device: TrustedDevice;
  current: boolean;
  now: number;
  pending: boolean;
  onRevoke: (deviceId: string) => void;
}) {
  const name = deviceName(device);
  const { meta, activity } = describe(device, now);
  return (
    <SettingsRow
      role="listitem"
      aria-label={name}
      className="gap-3.5"
      leading={
        <span className="grid size-8 place-items-center rounded-tile bg-fill-strong text-fg-muted">
          <DeviceIcon kind={device.kind} />
        </span>
      }
      label={
        <span className="flex items-center gap-2">
          <span id={`device-${device.id}`} className="truncate">
            {name}
          </span>
          {current && <span className="text-body-sm font-normal text-fg-muted">This browser</span>}
        </span>
      }
      description={meta}
    >
      <span className="flex flex-none items-center gap-1.5 text-body-sm text-fg-muted sm:w-37.5">
        <span
          aria-hidden="true"
          className={cn(
            "size-1.75 flex-none rounded-capsule",
            device.online ? "bg-status-done" : "bg-fg-subtle",
          )}
        />
        {activity}
      </span>
      {!current && (
        <Button
          type="button"
          variant="secondary"
          size="small"
          aria-describedby={`device-${device.id}`}
          disabled={pending}
          onClick={() => onRevoke(device.id)}
        >
          Revoke
        </Button>
      )}
    </SettingsRow>
  );
}

export function DeviceList({
  devices,
  now,
  pending,
  failed,
  onRevoke,
}: {
  devices: TrustedDevices;
  now: number;
  pending: boolean;
  failed: boolean;
  onRevoke: (deviceId: string) => void;
}) {
  return (
    <SettingsSection title="Devices that can access this computer">
      {failed && (
        <Alert variant="destructive">
          <AlertDescription>Failed to revoke device. Please try again.</AlertDescription>
        </Alert>
      )}
      <SettingsGroup role="list" className="text-body">
        {devices.devices.map((device) => (
          <DeviceRow
            key={device.id}
            device={device}
            current={device.id === devices.currentDeviceId}
            now={now}
            pending={pending}
            onRevoke={onRevoke}
          />
        ))}
      </SettingsGroup>
    </SettingsSection>
  );
}

/** "New device connected": other devices auto-trusted via Account awaiting confirmation, one banner each with "That's me" or "Not me, revoke". */
export function NewDeviceNotices({
  devices,
  pending,
  failed,
  onConfirm,
  onRevoke,
}: {
  devices: readonly TrustedDevice[];
  pending: boolean;
  failed: boolean;
  onConfirm: (deviceId: string) => void;
  onRevoke: (deviceId: string) => void;
}) {
  if (devices.length === 0 && !failed) return null;
  return (
    <SettingsGroup>
      {failed && (
        <Alert variant="destructive">
          <AlertDescription>Action did not complete. Please try again.</AlertDescription>
        </Alert>
      )}
      {devices.map((device) => (
        <NewDeviceBanner
          key={device.id}
          device={device}
          pending={pending}
          onConfirm={onConfirm}
          onRevoke={onRevoke}
        />
      ))}
    </SettingsGroup>
  );
}

/** Single "new device connected" banner. */
export function NewDeviceBanner({
  device,
  pending,
  onConfirm,
  onRevoke,
}: {
  device: TrustedDevice;
  pending: boolean;
  onConfirm: (deviceId: string) => void;
  onRevoke: (deviceId: string) => void;
}) {
  return (
    <div
      role="status"
      className="flex items-center gap-3 bg-fill-regular px-4 py-3 text-body not-first:border-t not-first:border-line-hair"
    >
      <span className="flex-none text-fg-muted">
        <DeviceIcon kind={device.kind} />
      </span>
      <span className="flex-1">
        {deviceName(device)} just connected to this computer through your account.
      </span>
      <Button
        type="button"
        variant="ghost"
        size="small"
        className="text-fg-muted"
        disabled={pending}
        onClick={() => onConfirm(device.id)}
      >
        That's me
      </Button>
      <Button
        type="button"
        variant="secondary"
        size="small"
        disabled={pending}
        onClick={() => onRevoke(device.id)}
      >
        Not me, revoke
      </Button>
    </div>
  );
}
