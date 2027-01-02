import { type Accessor, cleanup, computed, effect, untracked } from "nsh";
import {
  type LayoutShellSnapshot,
  type PaletteIndexSliceVm,
  type ShortcutsSnapshot,
  type SidebarSpacesSliceVm,
  SigoShortcuts,
  type WebSurfaceSnapshot,
} from "sigo-native";

import { currentTimestampMs } from "./palette-model.ts";
import { frontKey, itemsInFront, NOTHING_IN_FRONT, recordVisits } from "./palette-visits.ts";

/** An item must stay in front this long to count, so the steps of one navigation do not. */
const VISIT_SETTLE_MS = 300;

export interface PaletteVisitRecorderProps {
  readonly shortcuts: Accessor<ShortcutsSnapshot>;
  readonly layout: Accessor<LayoutShellSnapshot>;
  readonly sidebarSpaces: Accessor<SidebarSpacesSliceVm>;
  readonly webSurface: Accessor<WebSurfaceSnapshot>;
  readonly paletteIndex: Accessor<Pick<PaletteIndexSliceVm, "workspaces">>;
  readonly signedIn: Accessor<boolean>;
}

/**
 * Fills Recent of the Command palette. It is the only writer of Palette memory: it watches what is
 * in front, so the sidebar, a shortcut, the palette and a link all count the same (ADR-0065).
 */
export function PaletteVisitRecorder(props: PaletteVisitRecorderProps) {
  const inFront = computed(() =>
    itemsInFront({
      layout: props.layout(),
      spaces: props.sidebarSpaces(),
      webSurface: props.webSurface(),
      settings: props.shortcuts(),
      workspaces: props.paletteIndex().workspaces,
      signedIn: props.signedIn(),
    }),
  );
  const key = computed(() => frontKey(inFront()));
  const paletteOpen = computed(() => props.shortcuts().palette.open);
  let recorded = NOTHING_IN_FRONT;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function record() {
    clearTimeout(timer);
    const now = inFront();
    const before = recorded;
    recorded = now;
    const memory = recordVisits(props.shortcuts().paletteMemory, before, now, currentTimestampMs());
    if (!memory) return;
    void SigoShortcuts.savePaletteMemory({
      ...memory,
      visits: [...memory.visits],
      choices: [...memory.choices],
    }).catch(() => {
      // Recent is a convenience: without the disk it only forgets this visit.
    });
    if (now.place?.kind === "space") void SigoShortcuts.recordSpaceVisit(now.place.spaceId);
  }

  effect(() => {
    key();
    clearTimeout(timer);
    timer = setTimeout(() => untracked(record), VISIT_SETTLE_MS);
  });
  // The palette shows Recent at once, so it does not wait for the last navigation to settle.
  effect(() => {
    if (paletteOpen()) untracked(record);
  });
  cleanup(() => clearTimeout(timer));
  return null;
}
