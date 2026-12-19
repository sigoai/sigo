import { type Accessor, computed, Text, View } from "nsh";

import { Icon } from "../../ui/index.ts";
import { formatDirectorySyncHint } from "./tab-bar-model.ts";

export interface TitleBarHintsProps {
  /** Conditional observer presence label (e.g. `"iPhone is observing"`). */
  readonly viewerPresence: Accessor<string>;
  /** Conditional directory freshness state (e.g. `"fresh"`, `"syncing"`, `"stale"`). */
  readonly directoryFreshness: Accessor<string>;
}

/**
 * Right-side titlebar status hints (`slots.titleBar.trailing`, `DeskShell.dc.html`, `SIGO-1107`).
 * Renders conditional observer presence (`<Device> is observing`) and directory sync indicators
 * next to the Files sidebar toggle (`Cmd+Shift+E`).
 */
export function TitleBarHints(props: TitleBarHintsProps) {
  const observerLabel = computed(() => props.viewerPresence().trim());
  const syncLabel = computed(() => formatDirectorySyncHint(props.directoryFreshness()));

  return (
    <View testID="desk-titlebar-hints" class="flex-row items-center gap-2 shrink-0 select-none">
      {() => {
        const sync = syncLabel();
        if (!sync) return null;
        return (
          <View
            testID="desk-titlebar-sync-hint"
            role="status"
            accessibilityLabel={sync}
            class="flex-row items-center gap-1 px-1.5"
          >
            <Icon name="refresh-cw" size="xs" tone="subtle" />
            <Text class="text-(--text-caption) font-medium text-fg-subtle select-none">{sync}</Text>
          </View>
        );
      }}

      {() => {
        const viewer = observerLabel();
        if (!viewer) return null;
        return (
          <View
            testID="desk-titlebar-observer-hint"
            role="status"
            accessibilityLabel={viewer}
            class="flex-row items-center gap-1.5 px-1.5"
          >
            <Icon name="eye" size="xs" tone="subtle" />
            <Text class="text-(--text-caption) font-medium text-fg-subtle select-none">
              {viewer}
            </Text>
          </View>
        );
      }}
    </View>
  );
}
