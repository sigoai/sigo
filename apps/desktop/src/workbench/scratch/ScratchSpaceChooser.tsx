import { type Accessor, computed, type JSX, signal, Text, View } from "nsh";
import {
  type LayoutShellSnapshot,
  type ScratchSnapshot,
  type SidebarSpacesSliceVm,
  SigoComputer,
  SigoScratch,
} from "sigo-native";

import { computerName } from "../../sidebar/spaces-model.ts";
import { CapsuleButton, Dialog, DialogBody, Icon, toast } from "../../ui/index.ts";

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

function retry(testID: string, onPress: () => void): JSX.Element {
  return <CapsuleButton size="lg" testID={testID} label="Try again" onPress={onPress} />;
}

function message(testID: string, text: string, action: JSX.Element): JSX.Element {
  return (
    <View testID={testID} role="status" class="flex-col items-start gap-3.5">
      <Text class="text-(--text-body) leading-[20px] text-fg-muted">{text}</Text>
      {action}
    </View>
  );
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
  const cancelling = signal(false);

  const options = computed(() => {
    const spaces = props.sidebarSpaces?.();
    // Scratch opens on the core in front only.
    const known = (spaces?.computers ?? [])
      .filter(({ environmentId }) => environmentId === spaces?.activeEnvironmentId)
      .flatMap((computer) =>
        computer.spaces
          .filter(({ coreId }) => coreId === spaces?.activeCoreId)
          .map((space) => ({
            spaceId: space.spaceId,
            spaceName: space.displayName || "Space",
            computerName: computerName(computer),
            branch: space.branch ?? "",
          })),
      );
    const all =
      known.length > 0
        ? known
        : (props.layout?.().spaces ?? []).map((space) => ({
            spaceId: space.id,
            spaceName: space.name || "Space",
            computerName: "This computer",
            branch: "",
          }));
    const seen = new Set<string>();
    return all.filter((option) => {
      const spaceId = option.spaceId.trim();
      if (spaceId.length === 0 || seen.has(spaceId)) return false;
      seen.add(spaceId);
      return true;
    });
  });

  const offline = computed(() => {
    const current = props.scratch();
    return (
      current.phase === "needs_space" &&
      (current.disabledReason === "offline" || current.disabledReason === "core_lost")
    );
  });

  const handleSelect = async (spaceId: string) => {
    if (spaceId.trim().length === 0 || submitting()) return;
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
        await SigoScratch.openForSpace(spaceId);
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

  const handleCancel = async () => {
    if (cancelling()) return;
    cancelling.set(true);
    errorText.set("");
    try {
      if (props.onCancel) {
        props.onCancel();
      } else {
        await SigoScratch.cancelSpacePicker();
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
    if (!open) void handleCancel();
  };

  const handleClose = async () => {
    // The native modal restores its own pre-open focus as it goes away; restore the page only
    // after the dialog has fully closed so its focus restoration cannot win the race.
    if (props.onCancel) return;
    try {
      await SigoScratch.completeSpacePickerCancel();
    } catch (error: unknown) {
      reportActionFailure(error, "Could not return focus to the page. Click the page to continue.");
    }
  };

  const list = () => (
    <View
      testID="scratch-space-list"
      role="listbox"
      accessibilityLabel="Spaces"
      class="-mx-2 flex-col gap-0.5"
    >
      <Each of={options()} key={(option) => option.spaceId}>
        {(option) => (
          <View
            testID={`scratch-space-option-${option().spaceId}`}
            role="option"
            focusable={!submitting()}
            accessibilityLabel={`Scratch in ${option().computerName} / ${option().spaceName}`}
            class={`min-h-9 flex-row items-center gap-2 px-3 rounded-(--radius-row) corner-squircle cursor-default select-none focus-visible:outline-2 focus-visible:outline-line-focus ${submitting() ? "opacity-60" : "hover:bg-fill-hover"}`}
            onPress={() => {
              void handleSelect(option().spaceId);
            }}
          >
            <Icon name="folder" size="md" tone="muted" />
            <Text class="text-(--text-body) font-medium text-fg">{option().spaceName}</Text>
            <Text class="flex-1 min-w-0 text-(--text-body) text-fg-subtle truncate">
              {option().computerName}
            </Text>
            <Text class="shrink-0 text-(--text-label) text-fg-subtle">{option().branch}</Text>
          </View>
        )}
      </Each>
    </View>
  );

  return (
    <Dialog
      open={props.scratch().phase === "needs_space"}
      size="form"
      overMain
      closeOnEscape
      closeOnBackdropPress
      accessibilityLabel="Choose a Space for Scratch"
      testID="scratch-space-chooser"
      onOpenChange={handleOpenChange}
      onClose={() => void handleClose()}
    >
      <DialogBody
        title="Choose a Space for Scratch"
        titleTestID="scratch-space-chooser-title"
        description="No Space is open in this window. Scratch opens over this page, in the one you choose."
        problem={offline() ? undefined : errorText() || undefined}
        problemTestID="scratch-space-error"
        close={{ testID: "scratch-space-close", onPress: () => void handleCancel() }}
      >
        {() =>
          offline()
            ? message(
                "scratch-space-offline",
                "This computer is offline, so Scratch cannot open here.",
                retry("scratch-space-reconnect", () => void SigoComputer.retry()),
              )
            : options().length === 0
              ? message(
                  "scratch-space-empty",
                  "There is no Space yet. Create one, then open Scratch again.",
                  retry("scratch-space-empty-retry", () => {
                    void SigoScratch.open().catch((error: unknown) => {
                      reportActionFailure(
                        error,
                        "Could not open Scratch. Check the connection and try again.",
                      );
                    });
                  }),
                )
              : list()
        }
      </DialogBody>
    </Dialog>
  );
}
