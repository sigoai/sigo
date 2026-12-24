import type { EffectiveShortcutBindings } from "@sigo/keymap";
import type { LayoutShellSnapshot, PaletteIndexSliceVm } from "sigo-native";

import { spaceRefKey } from "../shell/space-ref.ts";
import type { QuickSwitchPhase, ScopeStack } from "./palette-model.ts";
import { buildRustCommandInputs } from "./palette-model.ts";
import type {
  PaletteQueryResultVm,
  PaletteResultGroupVm,
  PaletteResultRowVm,
  PaletteTextSpanVm,
} from "./palette-types.ts";

function splitSpan(text: string, query: string): PaletteTextSpanVm {
  const needle = query.trim();
  if (!needle) return { pre: text, hit: "", post: "" };
  const idx = text.toLowerCase().indexOf(needle.toLowerCase());
  if (idx === -1) return { pre: text, hit: "", post: "" };
  return {
    pre: text.slice(0, idx),
    hit: text.slice(idx, idx + needle.length),
    post: text.slice(idx + needle.length),
  };
}

function toneForId(id: string): number {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i += 1) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return (hash % 4) + 1;
}

/**
 * Synchronous fallback projection used before the first async `SigoProjection.queryPalette`
 * response arrives or inside standalone `nsh test` fixtures without a live projection runtime.
 */
export function buildFallbackPaletteProjection(params: {
  readonly query: string;
  readonly stack: ScopeStack;
  readonly actionsOpen: boolean;
  readonly quickSwitchPhase: QuickSwitchPhase;
  readonly layout: LayoutShellSnapshot | undefined;
  readonly paletteIndex: PaletteIndexSliceVm | undefined;
  readonly effective: EffectiveShortcutBindings;
  readonly signedIn: boolean;
  readonly sidebarCollapsed: boolean;
  readonly explainerReady: boolean;
}): PaletteQueryResultVm {
  const needle = params.query.trim().toLowerCase();
  const commands = buildRustCommandInputs(
    params.layout,
    params.effective,
    params.signedIn,
    params.sidebarCollapsed,
    params.explainerReady,
  );
  const rows: PaletteResultRowVm[] = [];

  for (const space of params.paletteIndex?.spaces ?? []) {
    if (needle && !space.displayName.toLowerCase().includes(needle)) continue;
    rows.push({
      id: `space:${spaceRefKey(space)}`,
      itemKind: "space",
      kindLabel: "Space",
      lead: {
        kind: "tile",
        value: space.displayName.slice(0, 1).toUpperCase() || "S",
        tone: toneForId(space.spaceId),
      },
      title: splitSpan(space.displayName, params.query),
      fullTitle: space.displayName,
      metaMatch: null,
      meta: [space.computerName, space.machineName, space.branch || space.folder]
        .filter(Boolean)
        .join(" · "),
      openCountLabel: null,
      statusDot: null,
      kbd: null,
      disabled: false,
      current:
        space.coreId === params.layout?.coreId && space.spaceId === params.layout.activeSpaceId,
      enterable: true,
      targetId: space.spaceId,
      targetRoute: "",
      inboxTarget: null,
      paneId: null,
      copyId: null,
      environmentId: space.environmentId,
      coreId: space.coreId,
      spaceId: space.spaceId,
      spaceName: space.displayName,
    });
  }

  for (const cmd of commands) {
    if (needle && !cmd.title.toLowerCase().includes(needle)) continue;
    rows.push({
      id: cmd.id,
      itemKind: cmd.kind,
      kindLabel: cmd.kind === "settings-page" ? "Settings" : "Command",
      lead: { kind: "icon", value: cmd.kind === "settings-page" ? "settings" : "command", tone: 0 },
      title: splitSpan(cmd.title, params.query),
      fullTitle: cmd.title,
      metaMatch: null,
      meta: cmd.unavailableReason ?? cmd.subtitle,
      openCountLabel: null,
      statusDot: null,
      kbd: cmd.shortcut,
      disabled: cmd.unavailableReason !== null,
      current: false,
      enterable: false,
      targetId: cmd.targetId,
      targetRoute: "",
      inboxTarget: null,
      paneId: null,
      copyId: null,
      environmentId: "",
      coreId: null,
      spaceId: null,
      spaceName: null,
    });
  }

  const groups: PaletteResultGroupVm[] =
    rows.length > 0 ? [{ id: "results", label: needle ? "Results" : "Recent", rows }] : [];
  const defaultSelectedId = (rows.find((row) => !row.disabled) ?? rows[0])?.id ?? "";
  return {
    placeholder: "Search or run a command",
    listLabel: needle ? "Results" : "Recent, Needs you, and Favorites",
    chips: [],
    groups,
    defaultSelectedId,
    hintsLeft: params.actionsOpen
      ? ["↑↓ Select", "↵ Choose"]
      : rows.length > 0
        ? ["↑↓ Select", "↵ Open", "⌘K Actions"]
        : [],
    hintsRight: params.actionsOpen ? ["esc Back"] : [needle ? "esc Clear" : "esc Close"],
  };
}
