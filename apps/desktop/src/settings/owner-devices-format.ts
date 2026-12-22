import type { OwnerDevice } from "sigo-native";

import type { IconName } from "../ui/index.ts";

export function deviceName(device: { readonly name?: string | null | undefined }): string {
  return device.name ?? "Unnamed device";
}

export function deviceIcon(kind: string | null | undefined): IconName {
  if (kind === "browser") return "globe";
  if (kind === "computer") return "laptop";
  return "smartphone";
}

/** How a sentence refers to the device: "the phone", "the browser". */
export function deviceNoun(kind: string | null | undefined): string {
  return kind === "phone" || kind === "tablet" || kind === "computer" || kind === "browser"
    ? kind
    : "device";
}

export function shortDay(atMs: number): string {
  return new Date(atMs).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function ago(atMs: number, nowMs: number): string {
  const minutes = Math.floor((nowMs - atMs) / 60_000);
  if (minutes < 2) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}

/** A device's second line: its state first, then how it was added (decision 0165). */
export function deviceLine(device: OwnerDevice, nowMs: number): string {
  const state = device.online
    ? "Online"
    : device.lastActiveAtMs == null
      ? "Never active"
      : `Last seen ${ago(device.lastActiveAtMs, nowMs)}`;
  const added = device.addedWithTicket ? "added with a QR code" : "signed in";
  if (device.addedAtMs == null) return `${state} · ${added}`;
  const recent = nowMs - device.addedAtMs < 120_000;
  return `${state} · ${added} ${recent ? "just now" : shortDay(device.addedAtMs)}`;
}

export function minutesLeft(expiresAtMs: number, nowMs: number): number {
  return Math.max(1, Math.ceil((expiresAtMs - nowMs) / 60_000));
}
