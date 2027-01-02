import { itemRefKey, type ItemRef } from "@sigo/commands";
import type { Accessor } from "nsh";
import type {
  LayoutShellSnapshot,
  PaletteIndexSliceVm,
  PaletteWebResultItemVm,
  ShortcutsSnapshot,
  SidebarSpacesSliceVm,
  WebSurfaceSnapshot,
} from "sigo-native";

import { normalizeDesktopSettingsSection } from "../settings/settings-sections.ts";
import { terminalInFront } from "../shell/terminal-ref.ts";
import {
  itemRefForPaletteRow,
  itemRefForRoute,
  rowIdsForItemKeys,
  type KnownWorkspaces,
  type PaletteItemTarget,
} from "./palette-item-ref.ts";
import { loadPaletteMemory, LOCAL_CORE_ID, recordPaletteVisit } from "./palette-registry.ts";

export interface PlaceInput {
  readonly layout: LayoutShellSnapshot;
  readonly spaces: SidebarSpacesSliceVm;
  readonly webSurface: WebSurfaceSnapshot;
  readonly settings: Pick<ShortcutsSnapshot, "dialogs" | "settingsSection">;
  readonly workspaces: KnownWorkspaces;
  readonly signedIn: boolean;
}

/**
 * The Palette items the person looks at now. Each one is a visit of its own when it changes:
 * closing Settings does not visit the Space behind it again.
 */
export interface ItemsInFront {
  readonly terminal: ItemRef | null;
  /** The Web page over the panes, or the Space they belong to. */
  readonly place: ItemRef | null;
  readonly settings: ItemRef | null;
}

export const NOTHING_IN_FRONT: ItemsInFront = { terminal: null, place: null, settings: null };

function refOf(
  itemKind: string,
  targetId: string,
  environmentId = "",
  coreId = "",
): ItemRef | null {
  if (!targetId) return null;
  const target: PaletteItemTarget = {
    itemKind,
    targetId,
    environmentId,
    coreId: coreId || LOCAL_CORE_ID,
    targetRoute: "",
    inboxTarget: null,
  };
  return itemRefForPaletteRow(target, []);
}

export function itemsInFront(input: PlaceInput): ItemsInFront {
  const { layout, spaces, webSurface, settings, workspaces, signedIn } = input;
  const { activeEnvironmentId, activeCoreId, activeSpaceId } = spaces;
  const { kind } = webSurface.presentation;
  const panesShown = kind !== "page";
  const terminal = terminalInFront(layout, panesShown);
  const space = panesShown
    ? refOf("space", activeSpaceId, activeEnvironmentId, activeCoreId)
    : null;
  return {
    terminal: terminal
      ? refOf("terminal", terminal.terminalId, terminal.environmentId, terminal.coreId)
      : null,
    place: kind === "page" ? itemRefForRoute(webSurface.activeRoute, workspaces) : space,
    settings: settings.dialogs.settingsOpen
      ? refOf("settings-page", normalizeDesktopSettingsSection(settings.settingsSection, signedIn))
      : null,
  };
}

/** The palette rows of the items in front, which are nowhere to go to (ADR-0065). */
export function rowIdsInFront(
  { terminal, place, settings }: ItemsInFront,
  webResults: readonly PaletteWebResultItemVm[],
): readonly string[] {
  const refs = [terminal, place, settings].flatMap((ref) => (ref ? [itemRefKey(ref)] : []));
  return rowIdsForItemKeys(refs, webResults);
}

/** What an open palette knows about the window. Fixtures leave parts of it out. */
interface PaletteWindow {
  readonly shortcuts: Accessor<ShortcutsSnapshot>;
  readonly layout?: Accessor<LayoutShellSnapshot>;
  readonly sidebarSpaces?: Accessor<SidebarSpacesSliceVm>;
  readonly webSurface?: Accessor<WebSurfaceSnapshot>;
  readonly paletteIndex?: Accessor<PaletteIndexSliceVm>;
}

export function currentRowIds(from: PaletteWindow, signedIn: boolean): readonly string[] {
  const { layout, sidebarSpaces, webSurface } = from;
  if (!layout || !sidebarSpaces || !webSurface) return [];
  const inFront = itemsInFront({
    layout: layout(),
    spaces: sidebarSpaces(),
    webSurface: webSurface(),
    settings: from.shortcuts(),
    workspaces: from.paletteIndex?.().workspaces ?? [],
    signedIn,
  });
  return rowIdsInFront(inFront, from.paletteIndex?.().webResults ?? []);
}

const keyOf = (ref: ItemRef | null) => (ref ? itemRefKey(ref) : "");

/** Changes only when something else came to the front. */
export function frontKey({ terminal, place, settings }: ItemsInFront): string {
  return JSON.stringify([terminal, place, settings].map(keyOf));
}

/**
 * Palette memory with a visit for each item that came to the front since `before`, or `null` when
 * there is none. The Space goes in after its terminal, so it is the first of the two in Recent.
 */
export function recordVisits(
  memoryInput: Parameters<typeof loadPaletteMemory>[0],
  before: ItemsInFront,
  now: ItemsInFront,
  at: number,
) {
  const stored = loadPaletteMemory(memoryInput);
  let memory = stored;
  for (const channel of ["terminal", "place", "settings"] as const) {
    const ref = now[channel];
    if (!ref || keyOf(before[channel]) === itemRefKey(ref)) continue;
    // What was visited last is not visited again, so a restart adds nothing.
    if (memory.visits[0]?.itemId !== itemRefKey(ref)) memory = recordPaletteVisit(memory, ref, at);
  }
  return memory === stored ? null : memory;
}
