import type { DeviceKind, TrustedDevice, TrustedDevices } from "@sigo/access/contract";
import { Ellipsis } from "lucide-react";
import { useState } from "react";

import {
  Alert,
  AlertDescription,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  SettingsGroup,
  SettingsRow,
} from "../../ui/index.ts";
import { LaptopIcon } from "../account/account-chrome.tsx";
import { RevokeDeviceDialog } from "./revoke-device-dialog.tsx";

/** A notice above the device rows: tinted, with a 16px gap so icon, text and buttons line up with the rows (decision 0165). */
export const NOTICE_CLASS =
  "flex items-center gap-4 rounded-card bg-fill-faint px-3.5 py-3 text-body ring-hairline ring-line-hair ring-inset";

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

/** Use the last activity only when the device is away. */
export function deviceLine(device: TrustedDevice, now: number): string {
  if (device.online || device.lastActiveAt === null) return "";
  const when =
    now - device.lastActiveAt < 7 * 86_400_000
      ? ago(device.lastActiveAt, now)
      : day(device.lastActiveAt);
  return `Used ${when}`;
}

function DeviceRow({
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
      className="min-h-10 gap-3.5 py-0 first:border-t-0"
      leading={
        <span className="flex text-fg-subtle">
          <DeviceIcon kind={device.kind} />
        </span>
      }
      label={
        <span className="flex items-center gap-2">
          <span className="truncate">{name}</span>
          {current && <span className="text-label text-fg-subtle">This browser</span>}
        </span>
      }
    >
      <span className="text-fg-subtle">{deviceLine(device, now)}</span>
      {!current && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="small"
              iconOnly
              aria-label={`More for ${name}`}
              disabled={pending}
            >
              <Ellipsis aria-hidden="true" className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <p className="m-0 px-2 py-1.5 text-label text-fg-subtle">
              {device.addedVia === "ticket" ? "Added with a QR code" : "Signed in"}
              {device.addedAt !== null && ` on ${day(device.addedAt)}`}
            </p>
            <DropdownMenuItem onSelect={() => setConfirming(true)}>Revoke…</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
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
      <SettingsGroup role="list" aria-label="Phones and browsers" className="text-body">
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

/** Unconfirmed devices on the selected computer. A disconnect takes effect immediately. */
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
    <div className="flex flex-col gap-2">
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

/** Both answers carry the same emphasis. */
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
    <div role="status" className="flex flex-wrap items-center gap-2 text-body">
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-semibold">{deviceName(device)} just connected. Was that you?</span>
        <span className="text-label text-fg-muted">It can open this computer now.</span>
      </span>
      <Button
        type="button"
        variant="secondary"
        size="small"
        disabled={pending}
        onClick={() => onConfirm(device.id)}
      >
        It was me
      </Button>
      <Button
        type="button"
        variant="secondary"
        size="small"
        disabled={pending}
        onClick={() => onRevoke(device.id)}
      >
        Disconnect it
      </Button>
    </div>
  );
}
