import type { DeviceKind, TrustedDevice, TrustedDevices } from "@sigo/access/contract";
import { useState } from "react";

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
import { RevokeDeviceDialog } from "./revoke-device-dialog.tsx";

// Device list and "new device connected" notices, matching the "Devices that can access this computer" section of DeskDevices.

/** Status column (dot and text) with a fixed width, so statuses line up across My computers and the device list (decision 0140). */
export const STATUS_COLUMN_CLASS =
  "flex flex-none items-center gap-1.5 text-label text-fg-muted sm:w-32.5";

/** Row action width shared by Remove and Revoke; rows without an action keep an empty slot of the same width. */
export const ROW_ACTION_CLASS = "w-17.5 flex-none";

/** Notice row inside a device group: same geometry as SettingsRow, content and divider 12px in (decision 0140). */
export const NOTICE_ROW_CLASS =
  "flex min-h-row-comfy items-center gap-3 px-3 py-2 text-body not-first:mx-3 not-first:border-t not-first:border-line-hair not-first:px-0";

export const KIND_LABELS: Record<DeviceKind, string> = {
  phone: "Phone",
  tablet: "Tablet",
  computer: "Computer",
  browser: "Browser",
};

function PhoneIcon() {
  return (
    <svg
      width="15"
      height="15"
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
      width="15"
      height="15"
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

/** Bare 15px computer icon for My computers rows (DeskDevices, decision 0134: no tile). */
export function ComputerIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinejoin="round"
      aria-hidden="true"
      className="flex-none text-fg-muted"
    >
      <rect x="1.8" y="2.8" width="12.4" height="8.4" rx="1.4" />
      <path d="M5.5 13.6h5M8 11.2v2.4" />
    </svg>
  );
}

export function DeviceIcon({ kind }: { kind: DeviceKind | null }) {
  if (kind === "browser") return <BrowserIcon />;
  if (kind === "computer") return <LaptopIcon size={15} />;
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
  const [confirming, setConfirming] = useState(false);
  const name = deviceName(device);
  const { meta, activity } = describe(device, now);
  return (
    <SettingsRow
      role="listitem"
      aria-label={name}
      className="gap-3"
      leading={
        <span className="flex text-fg-muted">
          <DeviceIcon kind={device.kind} />
        </span>
      }
      label={
        <span className="flex items-center gap-2">
          <span id={`device-${device.id}`} className="truncate">
            {name}
          </span>
          {current && (
            <span className="flex h-4.5 flex-none items-center rounded-capsule bg-fill-strong px-1.5 text-caption font-medium text-fg-muted">
              This browser
            </span>
          )}
        </span>
      }
      description={meta}
    >
      <span className={STATUS_COLUMN_CLASS}>
        <span
          aria-hidden="true"
          className={cn(
            "size-1.75 flex-none rounded-capsule",
            device.online ? "bg-status-done" : "bg-fg-subtle",
          )}
        />
        {activity}
      </span>
      {current ? (
        <span aria-hidden="true" className={ROW_ACTION_CLASS} />
      ) : (
        <Button
          type="button"
          variant="secondary"
          size="small"
          aria-describedby={`device-${device.id}`}
          disabled={pending}
          className={ROW_ACTION_CLASS}
          onClick={() => setConfirming(true)}
        >
          Revoke
        </Button>
      )}
      {confirming && (
        <RevokeDeviceDialog
          name={name}
          onCancel={() => setConfirming(false)}
          onRevoke={() => {
            setConfirming(false);
            onRevoke(device.id);
          }}
        />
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

/** "New device connected": other devices auto-trusted via Account awaiting confirmation, one banner each with "That's me" or "Not me, revoke" (no confirmation; Restore undoes it). */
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
    <div role="status" className={NOTICE_ROW_CLASS}>
      <span className="flex flex-none text-accent">
        <DeviceIcon kind={device.kind} />
      </span>
      <span className="min-w-0 flex-1">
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
