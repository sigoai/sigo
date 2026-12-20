import type { DeviceKind, TrustedDevice, TrustedDevices } from "@sigo/access/contract";
import { useState, type ReactNode } from "react";

import { Alert, AlertDescription, Button, cn, SettingsGroup, SettingsRow } from "../../ui/index.ts";
import { LaptopIcon } from "../account/account-chrome.tsx";
import { RevokeDeviceDialog } from "./revoke-device-dialog.tsx";

// Device rows and "new device connected" notices for "Devices that can access this computer" (DeskDevices, decisions
// 0143, 0158 and 0159): state leads each row's second line, one quiet action on the right, notices bleed by their padding.

/** A notice above the device rows: tinted, with a 16px gap so icon, text and buttons line up with the rows (decision 0165). */
export const NOTICE_CLASS =
  "flex items-center gap-4 rounded-card bg-fill-faint px-3.5 py-3 text-body ring-hairline ring-line-hair ring-inset";

/** Notices bleed 14px past the column, by their own padding, so their content sits on the rows' lines. */
export const NOTICES_BLEED_CLASS = "-mx-3.5 mb-2";

/** One quiet text action on a row's right (Revoke…, Remove…); its padding hangs past the row's edge. */
export const QUIET_ACTION_CLASS = "-mr-2 px-2 font-medium text-fg-muted";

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
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}

function deviceName(device: { name: string | null }) {
  return device.name ?? "Unnamed device";
}

/** A device's second line (decision 0165): its state first, then how it was added: `Online · signed in just now`. */
export function deviceLine(device: TrustedDevice, now: number): string {
  const state = device.online
    ? "Online"
    : device.lastActiveAt === null
      ? "Never active"
      : `Last seen ${ago(device.lastActiveAt, now)}`;
  const added = device.addedVia === "ticket" ? "added with a QR code" : "signed in";
  const when =
    device.addedAt === null
      ? ""
      : now - device.addedAt < 120_000
        ? " just now"
        : ` ${day(device.addedAt)}`;
  return `${state} · ${added}${when}`;
}

/** The state dot that leads a second line: filled green online, filled gray offline, hollow gray for an away computer. */
export function StateLine({
  online,
  hollow = false,
  children,
}: {
  online: boolean;
  hollow?: boolean;
  children: ReactNode;
}) {
  return (
    <span className="flex min-w-0 items-center gap-1.5 whitespace-nowrap">
      <span
        aria-hidden="true"
        className={cn(
          "size-1.75 flex-none rounded-capsule",
          online ? "bg-status-done" : hollow ? "border border-fg-subtle" : "bg-fg-subtle",
        )}
      />
      <span className="min-w-0 truncate">{children}</span>
    </span>
  );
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
          <span className="truncate">{name}</span>
          {current && (
            <span className="flex h-4.5 flex-none items-center rounded-capsule bg-fill-strong px-1.5 text-caption font-medium text-fg-muted">
              This browser
            </span>
          )}
        </span>
      }
      description={<StateLine online={device.online}>{deviceLine(device, now)}</StateLine>}
    >
      {!current && (
        <Button
          type="button"
          variant="ghost"
          size="small"
          aria-label={`Revoke ${name}`}
          aria-haspopup="dialog"
          disabled={pending}
          className={QUIET_ACTION_CLASS}
          onClick={() => setConfirming(true)}
        >
          Revoke…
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

/** The device rows of a computer opened through the relay; the caller draws the section and its notices. */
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
    <>
      {failed && (
        <Alert variant="destructive">
          <AlertDescription>Couldn't revoke the device. Try again</AlertDescription>
        </Alert>
      )}
      <SettingsGroup role="list" aria-label="Devices" className="text-body">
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
    </>
  );
}

/** "New device connected": other devices auto-trusted via Account awaiting confirmation, one notice each with "That's me" or "Not me, revoke" (no confirmation; Restore undoes it). */
export function NewDeviceNotices({
  devices,
  pending,
  failed,
  onConfirm,
  onRevoke,
  className,
}: {
  devices: readonly TrustedDevice[];
  pending: boolean;
  failed: boolean;
  onConfirm: (deviceId: string) => void;
  onRevoke: (deviceId: string) => void;
  className?: string | undefined;
}) {
  if (devices.length === 0 && !failed) return null;
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      {failed && (
        <Alert variant="destructive">
          <AlertDescription>That didn't go through. Try again</AlertDescription>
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
    </div>
  );
}

/** Single "new device connected" notice: accent device icon, what happened, what to do if it wasn't you. */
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
    <div role="status" className={NOTICE_CLASS}>
      <span className="mt-0.5 flex flex-none self-start text-accent">
        <DeviceIcon kind={device.kind} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-semibold text-fg">
          {deviceName(device)} just connected to this computer through your account
        </span>
        <span className="text-label text-fg-muted">
          If it wasn't you, revoke it now. It loses access right away
        </span>
      </span>
      <Button
        type="button"
        variant="ghost"
        size="small"
        className="font-medium text-fg-muted"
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
