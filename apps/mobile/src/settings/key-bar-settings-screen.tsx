// Key bar settings subpage (IOSSettings > Input > Key bar): lets the user choose which terminal key pages
// appear in TerminalKeyBar and resets to the default 3 pages (18 keys).
import { useStore } from "@sigo/state/react";
import { StyleSheet } from "react-native";

import {
  TERMINAL_KEY_BAR_PAGE_IDS,
  terminalKeyBarPagesStore,
  type TerminalKeyBarPageId,
} from "../storage/preferences-storage.ts";
import {
  FormScrollView,
  SettingsGroup,
  SettingsRow,
  TERMINAL_KEY_PAGES,
  Toggle,
} from "../ui/index.ts";

const PAGE_LABELS: Record<TerminalKeyBarPageId, string> = {
  common: "Common",
  control: "Control",
  symbols: "Moving around",
};

/** Summary displayed on Settings > Input > Key bar (e.g. `3 pages · 18 keys`). */
export function formatKeyBarSummary(enabledIds: readonly TerminalKeyBarPageId[]): string {
  const enabledSet = new Set<string>(enabledIds);
  const pages = TERMINAL_KEY_PAGES.filter((page) => enabledSet.has(page.id));
  const activePages = pages.length > 0 ? pages : TERMINAL_KEY_PAGES;
  const keyCount = activePages.reduce((sum, page) => sum + page.keys.length, 0);
  return `${activePages.length} ${activePages.length === 1 ? "page" : "pages"} · ${keyCount} keys`;
}

export function KeyBarSettingsScreen({
  scrollProps,
}: {
  readonly scrollProps?: Record<string, unknown>;
}) {
  const enabledIds = useStore(terminalKeyBarPagesStore, (value) => value);
  const enabledSet = new Set(enabledIds);
  const isDefault =
    enabledIds.length === TERMINAL_KEY_BAR_PAGE_IDS.length &&
    TERMINAL_KEY_BAR_PAGE_IDS.every((id) => enabledSet.has(id));

  function togglePage(id: TerminalKeyBarPageId, on: boolean) {
    if (on) {
      const next = TERMINAL_KEY_BAR_PAGE_IDS.filter(
        (pageId) => pageId === id || enabledSet.has(pageId),
      );
      terminalKeyBarPagesStore.setState(next);
      return;
    }
    const next = enabledIds.filter((pageId) => pageId !== id);
    if (next.length > 0) terminalKeyBarPagesStore.setState(next);
  }

  return (
    <FormScrollView
      testID="settings-key-bar"
      style={styles.screen}
      className="bg-surface-grouped"
      contentContainerClassName="gap-5 px-4 py-4"
      {...scrollProps}
    >
      <SettingsGroup
        caption="Key pages"
        footer="Turn off pages you don't use to reach the others with one swipe. At least one page stays on."
      >
        {TERMINAL_KEY_BAR_PAGE_IDS.map((id) => {
          const page = TERMINAL_KEY_PAGES.find((candidate) => candidate.id === id);
          const keysPreview = page
            ? page.keys.map((key) => (key.arrows ? "arrows" : key.glyph)).join(" · ")
            : "";
          const on = enabledSet.has(id);
          const locked = on && enabledIds.length <= 1;
          return (
            <SettingsRow
              key={id}
              label={PAGE_LABELS[id]}
              sub={keysPreview}
              control={
                <Toggle
                  on={on}
                  disabled={locked}
                  onChange={(next) => togglePage(id, next)}
                  accessibilityLabel={`${PAGE_LABELS[id]} key bar page`}
                  testID={`settings-key-bar-page-${id}`}
                />
              }
            />
          );
        })}
      </SettingsGroup>
      {!isDefault && (
        <SettingsGroup>
          <SettingsRow
            label="Reset to default"
            onPress={() => terminalKeyBarPagesStore.setState(TERMINAL_KEY_BAR_PAGE_IDS)}
            accessibilityRole="button"
            testID="settings-key-bar-reset"
          />
        </SettingsGroup>
      )}
    </FormScrollView>
  );
}

const styles = StyleSheet.create({ screen: { flex: 1 } });
