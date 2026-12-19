import { type Accessor, computed, Text, View } from "nsh";
import { Input } from "nsh/base";
import { type LayoutShellSnapshot, SigoLayout } from "sigo-native";

import { workbenchTokens } from "../tokens.ts";

export interface WorktreePickerOverlayProps {
  readonly layout: Accessor<LayoutShellSnapshot>;
}

/**
 * Native Worktree picker opened from the header Create menu -> "Open worktree" (`DP-078`).
 * Filters repository checkouts live and opens the selected checkout as a new Space & terminal.
 */
export function WorktreePickerOverlay(props: WorktreePickerOverlayProps) {
  const tokens = computed(() => workbenchTokens(props.layout().theme));

  return (
    <View testID="worktree-picker-container">
      {() => {
        const picker = props.layout().worktreePicker;
        if (!picker.open) {
          return null;
        }
        const firstEntry = picker.entries[0];
        return (
          <View
            testID="worktree-picker-dialog"
            role="dialog"
            class="flex flex-col gap-2 rounded-lg p-3"
            style={{
              backgroundColor: tokens().surfacePopover,
              borderColor: tokens().lineHair,
              borderWidth: 1,
              borderRadius: tokens().panelRadius,
            }}
          >
            <View class="flex-row items-center justify-between gap-2">
              <Text
                testID="worktree-picker-title"
                class="font-semibold"
                style={{ color: tokens().fg }}
              >
                Open worktree
              </Text>
              <View
                testID="worktree-picker-close"
                role="button"
                class="px-2 py-1"
                onPress={() => {
                  void SigoLayout.dispatch(JSON.stringify({ type: "closeWorktreePicker" }));
                }}
              >
                <Text style={{ color: tokens().fgMuted }}>Close</Text>
              </View>
            </View>

            <View testID="worktree-picker-filter-wrap">
              <Input
                value={picker.query}
                placeholder="Filter worktrees"
                autoFocus
                submitBehavior="submit"
                class="px-2 py-1"
                onChange={({ value }: { value: string }) => {
                  void SigoLayout.dispatch(
                    JSON.stringify({ type: "filterWorktrees", query: value }),
                  );
                }}
                onSubmit={() => {
                  if (firstEntry) {
                    void SigoLayout.dispatch(
                      JSON.stringify({ type: "enterWorktree", path: firstEntry.path }),
                    );
                  }
                }}
                onKeyPress={({ key }: { key: string }) => {
                  if (key === "Escape") {
                    void SigoLayout.dispatch(JSON.stringify({ type: "closeWorktreePicker" }));
                  }
                }}
              />
            </View>

            {picker.error.length > 0 ? (
              <Text testID="worktree-picker-error" role="alert" style={{ color: tokens().fgMuted }}>
                {picker.error}
              </Text>
            ) : null}

            <View testID="worktree-picker-list" class="flex flex-col gap-1">
              {picker.entries.map((entry) => (
                <View
                  testID={`worktree-option-${entry.path}`}
                  role="button"
                  class="flex-row items-center justify-between gap-2 px-2 py-1"
                  style={{
                    backgroundColor: tokens().fillRegular,
                    borderRadius: tokens().rowRadius,
                  }}
                  onPress={() => {
                    void SigoLayout.dispatch(
                      JSON.stringify({ type: "enterWorktree", path: entry.path }),
                    );
                  }}
                >
                  <Text style={{ color: tokens().fg }}>
                    {entry.branch.length > 0 ? `${entry.branch} (${entry.path})` : entry.path}
                  </Text>
                  {entry.spaceName.length > 0 ? (
                    <Text style={{ color: tokens().fgMuted }}>{entry.spaceName}</Text>
                  ) : null}
                </View>
              ))}
            </View>
          </View>
        );
      }}
    </View>
  );
}
