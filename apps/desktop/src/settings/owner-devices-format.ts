import type { ComputerEntrySnapshot, ComputersSnapshot, OwnerDevice } from "sigo-native";

import { resolveComputerUpdate } from "../sidebar/spaces-model.ts";
import type { IconName } from "../ui/index.ts";

export function deviceName(device: { readonly name?: string | null | undefined }): string {
  return device.name ?? "Unnamed device";
}

export function deviceIcon(kind: string | null | undefined): IconName {
  if (kind === "browser") return "globe";
  if (kind === "computer") return "laptop";
  return "smartphone";
}

export function shortDay(atMs: number): string {
  return new Date(atMs).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** "3 days", or nothing while it is too short to mention. */
function elapsed(atMs: number, nowMs: number): string {
  const minutes = Math.floor((nowMs - atMs) / 60_000);
  if (minutes < 2) return "";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"}`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"}`;
}

/** When a device was last here. One that is online has no word (Decision 0167). */
export function deviceState(device: OwnerDevice, nowMs: number): string {
  if (device.online) return "";
  if (device.lastActiveAtMs == null) return "Never used";
  const since = elapsed(device.lastActiveAtMs, nowMs);
  return since ? `${since} ago` : "Just now";
}

/** How a device got in, for its menu. */
export function deviceOrigin(device: OwnerDevice): string {
  const how = device.addedWithTicket ? "Added with a QR code" : "Signed in";
  return device.addedAtMs == null ? how : `${how}, ${shortDay(device.addedAtMs)}`;
}

/** Every computer linked to the account: what Settings lists and what the quota counts. */
export function linkedComputers(
  snapshot: ComputersSnapshot | undefined,
): readonly ComputerEntrySnapshot[] {
  return snapshot ? [...snapshot.computers, ...snapshot.settingsOnly] : [];
}

/** One word or two about a computer. One that is online has none (Decision 0167). */
export function computerState(computer: ComputerEntrySnapshot, nowMs: number): string {
  if (computer.isSelf) return "This computer";
  switch (computer.status) {
    case "online":
    case "pending_approval":
    case "refused":
      return "";
    case "connecting":
      return "Connecting…";
    case "update_computer":
    case "update_app":
      return resolveComputerUpdate(computer)?.label ?? "";
    default: {
      const since = computer.lastSeenAtMs ? elapsed(computer.lastSeenAtMs, nowMs) : "";
      return since ? `Offline for ${since}` : "Offline";
    }
  }
}
