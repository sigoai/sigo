import type { EffectiveShortcutBindings } from "@sigo/keymap";
import type { PaletteIndexSliceVm } from "sigo-native";

import { spaceRefKey } from "../shell/space-ref.ts";
import type { DesktopCommandContext } from "../shortcuts/desktop-command-routing.ts";
import type { QuickSwitchPhase, ScopeStack } from "./palette-model.ts";
import { buildRustCommandInputs } from "./palette-model.ts";
import type {
  PaletteQueryResultVm,
  PaletteResultGroupVm,
  PaletteResultRowVm,
  PaletteTextVm,
} from "./palette-types.ts";

function markQuery(text: string, query: string): PaletteTextVm {
  const needle = query.trim();
  const whole = [{ text, hit: false }];
  if (!needle) return whole;
  const idx = text.toLowerCase().indexOf(needle.toLowerCase());
  if (idx === -1) return whole;
  return [
    { text: text.slice(0, idx), hit: false },
    { text: text.slice(idx, idx + needle.length), hit: true },
    { text: text.slice(idx + needle.length), hit: false },
  ];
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
  readonly context: DesktopCommandContext;
  readonly paletteIndex: PaletteIndexSliceVm | undefined;
  readonly effective: EffectiveShortcutBindings;
  readonly signedIn: boolean;
}): PaletteQueryResultVm {
  const { layout } = params.context;
  const needle = params.query.trim().toLowerCase();
  const commands = buildRustCommandInputs(params.context, params.effective, params.signedIn);
  const rows: PaletteResultRowVm[] = [];

  for (const space of params.paletteIndex?.spaces ?? []) {
    if (needle && !space.displayName.toLowerCase().includes(needle)) continue;
    rows.push({
      id: `space:${spaceRefKey(space)}`,
      itemKind: "space",
      kindLabel: "Space",
      lead: { kind: "space", value: "", tone: 0 },
      title: markQuery(space.displayName, params.query),
      fullTitle: space.displayName,
      labels: [],
      metaMatch: null,
      meta: [space.computerName, space.machineName, space.branch || space.folder]
        .filter(Boolean)
        .join(" · "),
      openCountLabel: null,
      statusDot: null,
      kbd: null,
      disabled: false,
      current: space.coreId === layout?.coreId && space.spaceId === layout.activeSpaceId,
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
      title: markQuery(cmd.title, params.query),
      fullTitle: cmd.title,
      labels: [],
      metaMatch: null,
      meta: cmd.unavailableReason ?? "",
      openCountLabel: null,
      statusDot: null,
      kbd: cmd.shortcut ?? null,
      disabled: cmd.unavailableReason != null,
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
    hints: params.actionsOpen
      ? [{ label: "Choose", keys: ["↵"], action: "choose" }]
      : rows.length > 0
        ? [
            { label: "Open", keys: ["↵"], action: "choose" },
            { label: "Actions", keys: ["⌘", "K"], action: "actions" },
          ]
        : [],
  };
}
