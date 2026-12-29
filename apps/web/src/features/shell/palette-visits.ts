import { itemRefKey, type ItemRef } from "@sigo/commands";
import { FIRST_BOT } from "@sigo/commands/page-routes";
import { useEffect, useEffectEvent } from "react";

import { usePaletteAccount } from "../preferences/palette-account.ts";
import { recordPaletteVisit } from "../preferences/palette-memory-storage.ts";
import type { PageInFront } from "./navigation/page-in-front.ts";

/** What shows now, as the Palette items that lead to it, the closest one first. */
export function placesInFront(inFront: PageInFront): readonly ItemRef[] {
  if (inFront.kind !== "computer") return [];
  const { environmentId, terminal, space, computer, bot } = inFront;
  if (bot) return bot === FIRST_BOT ? [] : [{ kind: "bot", environmentId, botId: bot }];
  const places: ItemRef[] = [];
  if (terminal) {
    const { coreId, terminalId } = terminal;
    places.push({ kind: "terminal", environmentId, coreId, address: terminalId });
  }
  if (space) places.push({ kind: "space", environmentId, ...space });
  if (places.length === 0 && computer) places.push({ kind: "computer", environmentId });
  return places;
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
