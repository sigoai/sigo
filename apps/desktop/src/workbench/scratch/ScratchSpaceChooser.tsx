import { type Accessor, computed, signal, Text, View } from "nsh";
import {
  type LayoutShellSnapshot,
  type ScratchSnapshot,
  type SidebarSpacesSliceVm,
  SigoComputer,
  SigoScratch,
} from "sigo-native";

import { Button, Dialog, Icon, IconButton, toast } from "../../ui/index.ts";
import { buildWhereOptions } from "../new-terminal/new-terminal-model.ts";

export interface ScratchSpaceChooserProps {
  readonly scratch: Accessor<ScratchSnapshot>;
  readonly layout?: Accessor<LayoutShellSnapshot>;
  readonly sidebarSpaces?: Accessor<SidebarSpacesSliceVm>;
  readonly onOpenForSpace?: (spaceId: string) => Promise<void> | void;
  readonly onCancel?: () => void;
}

function reportActionFailure(error: unknown, fallback: string): void {
  toast({
    title: error instanceof Error && error.message.trim().length > 0 ? error.message : fallback,
    tone: "danger",
  });
}

/**
 * Dedicated Workspace Space chooser for Scratch (`Decision 0113`, `SIGO-1191`).
 *
 * Shown when `Cmd+J` has no usable or retained Workbench Files root. Selecting a Space opens its
 * Scratch over the current page via `openForSpace` without navigating Workspace or the Workbench;
 * cancelling restores focus to the page with its draft and selection unchanged.
 */
export function ScratchSpaceChooser(props: ScratchSpaceChooserProps) {
  const submitting = signal(false);
  const errorText = signal("");
  const lastAttemptedSpaceId = signal("");
  const cancelling = signal(false);

  const options = computed(() => {
    const all = buildWhereOptions(props.sidebarSpaces?.() ?? null, props.layout?.() ?? null);
    const seen = new Set<string>();
    return all.filter((option) => {
      const spaceId = option.spaceId.trim();
      // Scratch opens on the core in front only.
      if (!option.onFrontCore || spaceId.length === 0 || seen.has(spaceId)) return false;
      seen.add(spaceId);
      return true;
    });
  });

  const offline = computed(() => {
    const current = props.scratch();
    return (
      current.needsSpace &&
      (current.disabledReason === "offline" || current.disabledReason === "core_lost")
    );
  });

  const handleSelect = async (spaceId: string) => {
    if (spaceId.trim().length === 0 || submitting()) return;
    lastAttemptedSpaceId.set(spaceId);
    if (offline()) {
      errorText.set("This computer is offline. Reconnect, then choose a Space to open Scratch.");
      return;
    }
    submitting.set(true);
    errorText.set("");
    try {
      if (props.onOpenForSpace) {
        await props.onOpenForSpace(spaceId);
      } else {
        SigoScratch.openForSpace(spaceId);
      }
    } catch (error: unknown) {
      errorText.set(
        error instanceof Error
          ? error.message
          : "Could not open Scratch for this Space. Try again or choose another Space.",
      );
    } finally {
      submitting.set(false);
    }
  };

  const handleCancel = () => {
    if (cancelling()) return;
    cancelling.set(true);
    errorText.set("");
    try {
      if (props.onCancel) {
        props.onCancel();
      } else {
        SigoScratch.cancelSpacePicker();
      }
    } catch (error: unknown) {
      reportActionFailure(
        error,
        "Could not close the Space chooser. Try cancelling again or choose a Space.",
      );
    } finally {
      cancelling.set(false);
    }
  };

  const handleOpenChange = ({ open }: { readonly open: boolean }) => {
    if (!open) handleCancel();
  };

  const handleClose = () => {
    // The native modal restores its own pre-open focus as it goes away; restore the page only
    // after the dialog has fully closed so its focus restoration cannot win the race.
    if (props.onCancel) return;
    try {
      SigoScratch.completeSpacePickerCancel();
    } catch (error: unknown) {
      reportActionFailure(error, "Could not return focus to the page. Click the page to continue.");
    }
  };

  return (
    <Dialog
      open={props.scratch().needsSpace}
      size="md"
      scrim
      closeOnEscape
      closeOnBackdropPress
      accessibilityLabel="Choose a Space for Scratch"
      testID="scratch-space-chooser"
      class="w-[520px] p-0 bg-surface-card border border-line-hair rounded-(--radius-panel) overflow-hidden"
      onOpenChange={handleOpenChange}
      onClose={handleClose}
    >
      <View class="flex-col">
        <View class="flex-row items-center justify-between pt-[18px] pr-4 pb-1 pl-[22px]">
          <Text
            testID="scratch-space-chooser-title"
            class="text-(--text-title) font-semibold text-fg select-none"
          >
            Choose a Space for Scratch
          </Text>
          <IconButton
            icon="x"
            size="md"
            variant="ghost"
            accessibilityLabel="Cancel Scratch Space chooser"
            testID="scratch-space-close"
            class="rounded-(--radius-capsule) bg-fill-regular"
            onPress={handleCancel}
          />
        </View>

        <View class="flex-col gap-3 px-[22px] pt-3 pb-5">
          <Text class="text-(--text-body-sm) text-fg-muted select-none">
            No Workbench Files root is selected in this window. Choose a Space to open Scratch over
            this page.
          </Text>

          {() =>
            offline() ? (
              <View
                testID="scratch-space-offline"
                role="alert"
                class="flex-row items-center gap-2 px-3 py-2 rounded-(--radius-row) bg-fill-regular border border-line-hair"
              >
                <Icon name="alert-circle" size="sm" tone="danger" />
                <Text class="flex-1 text-(--text-body-sm) text-fg-muted">
                  This computer is offline. Reconnect to choose a Space.
                </Text>
                <Button
                  size="sm"
                  variant="secondary"
                  label="Retry connection"
                  testID="scratch-space-reconnect"
                  onPress={() => {
                    void SigoComputer.retry();
                  }}
                />
              </View>
            ) : errorText().length > 0 ? (
              <View
                testID="scratch-space-error"
                role="alert"
                class="flex-row items-center gap-2 px-3 py-2 rounded-(--radius-row) bg-fill-regular border border-danger"
              >
                <Icon name="alert-circle" size="sm" tone="danger" />
                <Text class="flex-1 text-(--text-body-sm) text-danger">{errorText()}</Text>
                {lastAttemptedSpaceId().length > 0 ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    label="Retry"
                    testID="scratch-space-retry"
                    disabled={submitting()}
                    onPress={() => {
                      void handleSelect(lastAttemptedSpaceId());
                    }}
                  />
                ) : null}
              </View>
            ) : null
          }

          {() =>
            options().length === 0 ? (
              <View
                testID="scratch-space-empty"
                role="status"
                class="flex-col items-start gap-2 px-3 py-3 rounded-(--radius-row) bg-fill-regular"
              >
                <Text class="text-(--text-body-sm) text-fg-muted">
                  No Spaces are available for Scratch. Open or create a Space in the Workbench, then
                  try again.
                </Text>
                <Button
                  size="sm"
                  variant="secondary"
                  label="Retry"
                  testID="scratch-space-empty-retry"
                  onPress={() => {
                    void SigoScratch.open().catch((error: unknown) => {
                      reportActionFailure(
                        error,
                        "Could not open Scratch. Check the connection and try again.",
                      );
                    });
                  }}
                />
              </View>
            ) : (
              <View
                testID="scratch-space-list"
                role="listbox"
                accessibilityLabel="Spaces"
                class="flex-col gap-1.5"
              >
                <Each of={options()} key={(option) => option.spaceId}>
                  {(option) => (
                    <View
                      testID={`scratch-space-option-${option().spaceId}`}
                      role="option"
                      focusable={!submitting()}
                      accessibilityLabel={`Scratch in ${option().computerName} / ${option().spaceName}`}
                      class={
                        submitting()
                          ? "h-[46px] flex-row items-center gap-2 px-3 rounded-(--radius-card) corner-squircle bg-fill-regular opacity-60 cursor-default select-none"
                          : "h-[46px] flex-row items-center gap-2 px-3 rounded-(--radius-card) corner-squircle bg-fill-regular hover:bg-fill-hover cursor-default select-none"
                      }
                      onPress={() => {
                        void handleSelect(option().spaceId);
                      }}
                    >
                      <View class="w-[22px] h-[22px] items-center justify-center rounded-(--radius-inner) bg-accent-dim">
                        <Text class="text-(--text-caption) font-semibold text-accent">
                          {option().tileLetter}
                        </Text>
                      </View>
                      <View class="flex-1 flex-col min-w-0">
                        <Text class="text-(--text-body) font-medium text-fg truncate">
                          {option().spaceName}
                        </Text>
                        <Text class="text-(--text-caption) text-fg-subtle truncate">
                          {option().worktreeName.length > 0
                            ? `${option().computerName} / ${option().worktreeName}`
                            : option().computerName}
                        </Text>
                      </View>
                      {option().branch.length > 0 ? (
                        <Text class="text-(--text-caption) text-fg-subtle truncate">
                          {option().branch}
                        </Text>
                      ) : null}
                    </View>
                  )}
                </Each>
              </View>
            )
          }
        </View>

        <View class="flex-row items-center justify-end gap-2 px-[22px] pt-3.5 pb-[18px]">
          <Button
            size="md"
            variant="secondary"
            label="Cancel"
            testID="scratch-space-cancel"
            onPress={handleCancel}
          />
        </View>
      </View>
    </Dialog>
  );
}
