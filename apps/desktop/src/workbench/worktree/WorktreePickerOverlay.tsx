import { type Accessor, computed, effect, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { type LayoutShellSnapshot, SigoLayout } from "sigo-native";

import { Dialog, Icon, IconButton } from "../../ui/index.ts";

export interface WorktreePickerOverlayProps {
  readonly layout: Accessor<LayoutShellSnapshot>;
  readonly onDispatchIntent?: (intent: Record<string, unknown>) => void;
}

/**
 * Computes the preview target path for a new Git worktree branch matching `DeskWorktrees.dc.html`.
 */
export function previewWorktreeBranchPath(sourceCheckout: string, branch: string): string {
  const base = sourceCheckout.replace(/\/+$/, "");
  const sanitized = branch.trim().replaceAll("/", "+");
  if (!base || !sanitized) return "";
  return `${base}.worktrees/${sanitized}`;
}

/**
 * Centered floating Worktree dialog (`DeskWorktrees.dc.html`, `DP-078`, `DU-012`, SIGO-1111).
 *
 * Supports both browsing/opening existing checkouts (`mode="open"`) and creating a new branch
 * worktree (`mode="new"`, backed by SIGO-1102 `EnterWorktreeChoice::Branch`), with keyboard
 * navigation and inline error surfacing.
 */
export function WorktreePickerOverlay(props: WorktreePickerOverlayProps) {
  const picker = computed(() => props.layout().worktreePicker);
  const selectedIndex = signal(0);
  const branchDraft = signal("");

  const dispatch = (intent: Record<string, unknown>) => {
    if (props.onDispatchIntent) {
      props.onDispatchIntent(intent);
      return;
    }
    void SigoLayout.dispatch(JSON.stringify(intent)).catch(() => {
      // Non-fatal in standalone fixtures.
    });
  };

  // Clamp selected index whenever filtered entries change.
  effect(() => {
    const len = picker().entries.length;
    if (len === 0) {
      selectedIndex.set(0);
    } else if (selectedIndex() >= len) {
      selectedIndex.set(len - 1);
    }
  });

  // Reset branch draft when opening.
  let wasOpen = false;
  effect(() => {
    const open = picker().open;
    if (open && !wasOpen) {
      selectedIndex.set(0);
      branchDraft.set("");
    }
    wasOpen = open;
  });

  const isNewMode = computed(() => picker().mode === "new");

  const handleClose = () => {
    dispatch({ type: "closeWorktreePicker" });
  };

  const handleConfirm = () => {
    if (isNewMode()) {
      dispatch({ type: "enterWorktreeBranch", branch: branchDraft() });
      return;
    }
    const entries = picker().entries;
    const chosen = entries[selectedIndex()] ?? entries[0];
    if (chosen) {
      dispatch({ type: "enterWorktree", path: chosen.path });
    }
  };

  const handleKeyPress = (event: { key: string }) => {
    if (event.key === "Escape") {
      handleClose();
      return;
    }
    if (!isNewMode()) {
      const len = picker().entries.length;
      if (event.key === "ArrowDown" && len > 0) {
        selectedIndex.set((selectedIndex() + 1) % len);
        return;
      }
      if (event.key === "ArrowUp" && len > 0) {
        selectedIndex.set((selectedIndex() - 1 + len) % len);
        return;
      }
    }
    if (event.key === "Enter") {
      handleConfirm();
    }
  };

  return (
    <View
      testID="worktree-picker-container"
      class="absolute inset-0"
      style={{ pointerEvents: "box-none" }}
    >
      <Dialog
        open={picker().open}
        size="md"
        scrim
        closeOnEscape
        closeOnBackdropPress
        accessibilityLabel={isNewMode() ? "New worktree" : "Open worktree"}
        testID="worktree-picker-dialog"
        class="w-[525px] p-[19px] bg-surface-card border border-line-hair rounded-(--radius-panel) overflow-hidden"
        onOpenChange={({ open }) => {
          if (!open) handleClose();
        }}
      >
        {() => {
          const current = picker();
          const newMode = current.mode === "new";
          const title = newMode ? "New worktree" : "Open worktree";
          const label = newMode ? "Branch name" : "Filter worktrees";
          const actionLabel = newMode ? "Create worktree" : "Open worktree";
          const keysHint = newMode ? "Esc Close" : "Up and down to move, Esc to close";
          const targetPreview = previewWorktreeBranchPath(current.sourceCheckout, branchDraft());
          const selectedEntry = current.entries[selectedIndex()] ?? current.entries[0];

          return (
            <View class="flex-col gap-[15px]">
              {/* Header */}
              <View class="flex-row items-start justify-between gap-2">
                <View class="flex-1 flex-col gap-1.5">
                  <Text
                    testID="worktree-picker-title"
                    class="text-(--text-title-lg) font-medium text-fg select-none"
                  >
                    {title}
                  </Text>
                  {current.sourceCheckout.length > 0 ? (
                    <Text
                      testID="worktree-picker-source"
                      class="text-(--text-label) font-mono text-fg-subtle truncate"
                    >
                      {current.sourceCheckout}
                    </Text>
                  ) : null}
                </View>

                <View class="flex-row items-center gap-1.5">
                  <View
                    testID="worktree-picker-mode-toggle"
                    role="button"
                    focusable
                    accessibilityLabel={
                      newMode ? "Switch to open worktree" : "Switch to new worktree"
                    }
                    class="h-[28px] px-2.5 items-center justify-center rounded-(--radius-capsule) bg-fill-regular hover:bg-fill-hover cursor-default select-none"
                    onPress={() =>
                      dispatch({
                        type: "setWorktreePickerMode",
                        mode: newMode ? "open" : "new",
                      })
                    }
                  >
                    <Text class="text-(--text-label) text-fg-muted">
                      {newMode ? "Open existing" : "New branch"}
                    </Text>
                  </View>

                  <IconButton
                    icon="x"
                    size="md"
                    variant="ghost"
                    accessibilityLabel="Close"
                    testID="worktree-picker-close"
                    class="rounded-(--radius-capsule) bg-fill-regular"
                    onPress={handleClose}
                  />
                </View>
              </View>

              {/* Input */}
              <View testID="worktree-picker-filter-wrap" class="flex-col gap-1.5">
                <Text class="text-(--text-body) font-medium text-fg select-none">{label}</Text>
                {newMode ? (
                  <Input
                    testID="worktree-picker-branch-input"
                    accessibilityLabel="Branch name"
                    value={branchDraft()}
                    placeholder="feature/my-branch"
                    autoFocus
                    submitBehavior="submit"
                    class="h-[40px] px-4 rounded-(--radius-capsule) border border-line-well-focus bg-fill-regular text-(--text-body-lg) text-fg"
                    onChange={({ value }: { value: string }) => {
                      branchDraft.set(value);
                    }}
                    onSubmit={handleConfirm}
                    onKeyPress={handleKeyPress}
                  />
                ) : (
                  <Input
                    testID="worktree-picker-filter-input"
                    accessibilityLabel="Filter worktrees"
                    value={current.query}
                    placeholder="Branch, directory or path"
                    autoFocus
                    submitBehavior="submit"
                    class="h-[40px] px-4 rounded-(--radius-capsule) border border-line-well-focus bg-fill-regular text-(--text-body-lg) text-fg"
                    onChange={({ value }: { value: string }) => {
                      dispatch({ type: "filterWorktrees", query: value });
                    }}
                    onSubmit={handleConfirm}
                    onKeyPress={handleKeyPress}
                  />
                )}
              </View>

              {/* Error */}
              {current.error.length > 0 ? (
                <View
                  testID="worktree-picker-error"
                  role="alert"
                  class="flex-row items-center gap-2 px-3 py-2 rounded-(--radius-row) bg-fill-regular border border-danger"
                >
                  <Icon name="alert-circle" size="sm" tone="danger" />
                  <Text class="flex-1 text-(--text-body-sm) text-danger">{current.error}</Text>
                </View>
              ) : null}

              {/* Open mode checkout listbox */}
              {!newMode ? (
                <View
                  testID="worktree-picker-list"
                  role="listbox"
                  accessibilityLabel="Checkouts"
                  class="flex-col gap-1"
                >
                  {current.entries.map((entry, idx) => {
                    const isSelected = idx === selectedIndex();
                    const dirName = entry.path.replace(/\/+$/, "").split("/").at(-1) ?? entry.path;
                    return (
                      <View
                        testID={`worktree-option-${entry.path}`}
                        role="option"
                        focusable
                        accessibilityLabel={
                          entry.branch.length > 0 ? `${entry.branch}, ${entry.path}` : entry.path
                        }
                        class={
                          isSelected
                            ? "flex-col gap-0.5 px-3 py-2 rounded-(--radius-inner) border border-line-focus bg-fill-hover cursor-default select-none"
                            : "flex-col gap-0.5 px-3 py-2 rounded-(--radius-inner) border border-line hover:bg-fill-hover cursor-default select-none"
                        }
                        onPress={() => {
                          selectedIndex.set(idx);
                          dispatch({ type: "enterWorktree", path: entry.path });
                        }}
                      >
                        <View class="flex-row items-center gap-2">
                          <Text class="text-(--text-body) font-semibold text-fg">
                            {entry.branch.length > 0 ? entry.branch : entry.head || dirName}
                          </Text>
                          <Text class="text-(--text-body) text-fg-muted">{dirName}</Text>
                          {entry.isMain ? (
                            <View class="px-1.5 rounded-(--radius-capsule) border border-line">
                              <Text class="text-(--text-caption) text-fg-muted">Main checkout</Text>
                            </View>
                          ) : null}
                          {entry.spaceName.length > 0 ? (
                            <View class="px-1.5 rounded-(--radius-capsule) border border-line">
                              <Text class="text-(--text-caption) text-fg-muted">Space open</Text>
                            </View>
                          ) : null}
                        </View>
                        <Text class="text-(--text-label) font-mono text-fg-subtle truncate">
                          {entry.path}
                        </Text>
                      </View>
                    );
                  })}
                </View>
              ) : null}

              {/* Status hint */}
              <View testID="worktree-picker-hint" role="status" class="flex-col gap-1">
                <Text class="text-(--text-body) text-fg-muted select-none">
                  {newMode
                    ? "Enter creates the branch from this checkout's HEAD and opens its Space."
                    : selectedEntry
                      ? `Enter opens ${selectedEntry.spaceName || selectedEntry.branch || "selected checkout"} in its last available Tab.`
                      : "Select a worktree checkout to open its Space."}
                </Text>
                {newMode && targetPreview.length > 0 ? (
                  <Text
                    testID="worktree-picker-target-preview"
                    class="text-(--text-label) font-mono text-fg-subtle truncate"
                  >
                    {targetPreview}
                  </Text>
                ) : null}
              </View>

              {/* Footer */}
              <View class="flex-row items-center justify-end gap-2">
                <Text class="flex-1 text-(--text-label) text-fg-subtle select-none">
                  {keysHint}
                </Text>
                <View
                  testID="worktree-picker-cancel"
                  role="button"
                  focusable
                  accessibilityLabel="Cancel"
                  class="h-[38px] px-4 items-center justify-center rounded-(--radius-capsule) bg-fill-regular hover:bg-fill-hover cursor-default select-none"
                  onPress={handleClose}
                >
                  <Text class="text-(--text-body) font-semibold text-fg">Cancel</Text>
                </View>
                <View
                  testID="worktree-picker-confirm"
                  role="button"
                  focusable
                  accessibilityLabel={actionLabel}
                  class="h-[38px] px-4 items-center justify-center rounded-(--radius-capsule) bg-fill-primary hover:opacity-90 cursor-default select-none"
                  onPress={handleConfirm}
                >
                  <Text class="text-(--text-body) font-semibold text-fg-on-primary">
                    {actionLabel}
                  </Text>
                </View>
              </View>
            </View>
          );
        }}
      </Dialog>
    </View>
  );
}
