import {
  applyLayoutEdit,
  LayoutEditConflicted,
  LayoutEditRefused,
  LayoutEditUnconfirmed,
  type LayoutReceipt,
  type LayoutView,
} from "@sigo/layout/client";
import type { LayoutIntent } from "@sigo/layout/contract";
import { queryKeys } from "@sigo/state/react";
import type { QueryClient } from "@tanstack/react-query";

import type { EnvironmentConnection } from "../environment/connection.ts";

/** What this phone can make on a computer; it names the thing in the message about a failure. */
type Made = "terminal" | "Space";

export function randomCreationId(): string {
  const randomUUID = globalThis.crypto?.randomUUID?.bind(globalThis.crypto);
  if (randomUUID) return randomUUID();
  // RFC 4122 v4 fallback for environments lacking crypto.randomUUID.
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (char) => {
    const rand = Math.floor(Math.random() * 16);
    const value = char === "x" ? rand : (rand & 0x3) | 0x8;
    return value.toString(16);
  });
}

/** Applies one edit, and shows its layout at once instead of waiting for the stream. */
export async function editLayout(
  connection: EnvironmentConnection,
  queryClient: QueryClient,
  edit: { readonly coreId: string; readonly version: number; readonly intent: LayoutIntent },
): Promise<LayoutReceipt> {
  const receipt = await applyLayoutEdit(connection.rpc, edit);
  queryClient.setQueryData<LayoutView>(
    queryKeys.environment(connection.id, "layout", edit.coreId),
    (existing) => {
      if (!existing) return receipt.snapshot;
      return existing.version > receipt.snapshot.version
        ? existing
        : { ...existing, ...receipt.snapshot };
    },
  );
  return receipt;
}

export function layoutEditErrorMessage(error: unknown, made: Made): string {
  if (error instanceof LayoutEditUnconfirmed)
    return `The computer did not confirm the new ${made}. Look for it here before you try again.`;
  if (error instanceof LayoutEditRefused) {
    if (error.reason === "denied")
      return "This phone is not allowed to start terminals on this computer.";
    if (error.reason === "not-found") return "This Space or computer is no longer available.";
  }
  if (error instanceof LayoutEditConflicted)
    return "The layout kept changing on another device. Please try again.";
  return `Could not make a ${made} right now. Please try again.`;
}
