import { itemRefKey, type ItemRef } from "@sigo/commands";
import { useEffect, useEffectEvent } from "react";

import { usePaletteAccount } from "../preferences/palette-account.ts";
import { recordPaletteVisit } from "../preferences/palette-memory-storage.ts";
import type { PageInFront } from "./sidebar/sidebar.tsx";

/** The place that shows, as the Palette item that leads to it. */
export function placeInFront(inFront: PageInFront, botId: string | undefined): ItemRef | undefined {
  if (inFront.kind !== "computer") return undefined;
  const { environmentId, terminal, space, computer } = inFront;
  if (botId) return { kind: "bot", environmentId, botId };
  if (terminal)
    return {
      kind: "terminal",
      environmentId,
      coreId: terminal.coreId,
      address: terminal.terminalId,
    };
  if (space) return { kind: "space", environmentId, ...space };
  return computer ? { kind: "computer", environmentId } : undefined;
}

/** Keeps where the person was, for Recent and the order of the palette. Ids only, on this device. */
export function useRecordedVisits(place: ItemRef | undefined, known: boolean): void {
  const account = usePaletteAccount();
  const record = useEffectEvent(() => {
    if (place && account) recordPaletteVisit(account, place);
  });
  const visit = place && known && account ? itemRefKey(place) : undefined;
  useEffect(() => {
    if (visit) record();
  }, [visit]);
}
