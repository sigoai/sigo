import { type Accessor, computed, effect, keymap, signal, Text, View } from "nsh";
import {
  type LayoutShellSnapshot,
  type SidebarSpacesSliceVm,
  SigoLayout,
  type WorktreeEntryVm,
} from "sigo-native";

import {
  CapsuleButton,
  Dialog,
  DialogBody,
  Icon,
  SettingsField,
  SettingsInput,
} from "../../ui/index.ts";

export interface WorktreePickerOverlayProps {
  readonly layout: Accessor<LayoutShellSnapshot>;
  readonly sidebarSpaces?: Accessor<SidebarSpacesSliceVm>;
  readonly onDispatchIntent?: (intent: Record<string, unknown>) => Promise<void> | void;
}

type Dispatch = (intent: Record<string, unknown>) => Promise<void>;

interface WorktreeViewProps {
  readonly picker: Accessor<LayoutShellSnapshot["worktreePicker"]>;
  /** The repository, by the folder of its main checkout. */
  readonly repository: Accessor<string>;
  readonly dispatch: Dispatch;
  readonly onClose: () => void;
}

function folderName(path: string): string {
  return path.replace(/\/+$/, "").split("/").at(-1) ?? path;
}

/** Makes a worktree, or opens one of those that exist (`DeskWorktrees`). */
export function WorktreePickerOverlay(props: WorktreePickerOverlayProps) {
  const picker = computed(() => props.layout().worktreePicker);
  const isOpen = computed(() => picker().open);
  const isNew = computed(() => picker().mode === "new");
  const repository = computed(() => {
    const { entries, sourceCheckout } = picker();
    return (
      folderName(entries.find(({ isMain }) => isMain)?.path ?? sourceCheckout) || "this folder"
    );
  });
  const computerName = () => {
    const spaces = props.sidebarSpaces?.();
    return spaces?.computers.find(
      ({ environmentId }) => environmentId === spaces.activeEnvironmentId,
    )?.name;
  };

  const dispatch: Dispatch = async (intent) => {
    if (props.onDispatchIntent) await props.onDispatchIntent(intent);
    else await SigoLayout.dispatch(JSON.stringify(intent));
  };
  const close = () => {
    dispatch({ type: "closeWorktreePicker" }).catch(() => {
      // Closing keeps nothing, so there is nothing to say.
    });
  };

  return (
    <View
      testID="worktree-picker-container"
      class="absolute inset-0"
      style={{ pointerEvents: "box-none" }}
    >
      <Dialog
        open={isOpen()}
        size="form"
        scrim
        closeOnEscape
        closeOnBackdropPress
        accessibilityLabel={isNew() ? "New worktree" : "Open worktree"}
        testID="worktree-picker-dialog"
        onOpenChange={({ open }) => {
          if (!open) close();
        }}
      >
        {() => {
          // Built again each time it opens, so nothing typed before is left.
          if (!isOpen()) return null;
          const shared = { picker, repository, dispatch, onClose: close };
          return isNew() ? (
            <NewWorktree {...shared} />
          ) : (
            <OpenWorktree {...shared} computerName={computerName} />
          );
        }}
      </Dialog>
    </View>
  );
}

function NewWorktree(props: WorktreeViewProps) {
  const branch = signal("");
  const busy = signal(false);
  const failed = signal("");
  /** The worktree that has the branch already. */
  const taken = computed(() => {
    const typed = branch().trim();
    return typed ? props.picker().entries.find((entry) => entry.branch === typed) : undefined;
  });
  const from = () => {
    const { entries, sourceCheckout } = props.picker();
    return entries.find(({ path }) => path === sourceCheckout)?.branch || "this checkout";
  };
  const error = () => {
    const other = taken();
    if (other) return `${other.branch} has a worktree already. Open it, or type another name.`;
    return failed() || props.picker().error || undefined;
  };

  const confirm = async () => {
    if (busy() || !branch().trim()) return;
    const other = taken();
    busy.set(true);
    failed.set("");
    try {
      await props.dispatch(
        other
          ? { type: "enterWorktree", path: other.path }
          : { type: "enterWorktreeBranch", branch: branch().trim() },
      );
    } catch (reason: unknown) {
      failed.set(reason instanceof Error ? reason.message : "No worktree was made. Try again.");
    } finally {
      busy.set(false);
    }
  };

  return (
    <DialogBody
      title="New worktree"
      titleTestID="worktree-picker-title"
      description={`A second copy of ${props.repository()} on its own branch, so new work does not touch what is open now.`}
      cancel={{ testID: "worktree-picker-cancel", onPress: props.onClose }}
      action={{
        testID: "worktree-picker-confirm",
        label: taken() ? "Open worktree" : "Create worktree",
        busy: busy() ? (taken() ? "Opening…" : "Creating…") : undefined,
        waiting: !branch().trim(),
        onPress: () => void confirm(),
      }}
    >
      <SettingsField
        tight
        label="Branch"
        error={error()}
        errorTestID="worktree-picker-error"
        helper={`Starts from the last commit of ${from()}. Changes that are not committed stay there.`}
      >
        <SettingsInput
          testID="worktree-picker-branch-input"
          accessibilityLabel="Branch"
          autoFocus
          autoCorrect={false}
          value={branch()}
          placeholder="Name of the new branch"
          onChange={({ value }) => {
            branch.set(value);
            failed.set("");
          }}
          onSubmit={() => void confirm()}
        />
      </SettingsField>
    </DialogBody>
  );
}

function OpenWorktree(
  props: WorktreeViewProps & { readonly computerName: Accessor<string | undefined> },
) {
  const query = computed(() => props.picker().query.trim());
  /** The row the arrow keys moved to. A new search starts at the top again. */
  const moved = signal({ query: "", index: 0 });
  const failed = signal("");
  const entries = () => props.picker().entries;
  const current = () =>
    moved().query === query() ? Math.min(moved().index, Math.max(0, entries().length - 1)) : 0;
  const shows = computed<"none" | "noMatch" | "list">(() => {
    if (entries().length === 0) return query() ? "noMatch" : "none";
    // Only the main checkout is not a list to choose from.
    return !query() && entries().every(({ isMain }) => isMain) ? "none" : "list";
  });
  const searches = computed(() => shows() !== "none");

  const run = (intent: Record<string, unknown>) => {
    failed.set("");
    props.dispatch(intent).catch((reason: unknown) => {
      failed.set(reason instanceof Error ? reason.message : "It did not open. Try again.");
    });
  };
  const openEntry = (entry: WorktreeEntryVm | undefined) => {
    if (entry) run({ type: "enterWorktree", path: entry.path });
  };
  const move = (step: number) => {
    const count = entries().length;
    if (count > 0) moved.set({ query: query(), index: (current() + step + count) % count });
  };

  // The search field has the keyboard, and an input keeps the arrow keys to itself.
  effect(() => {
    const options = { when: "always", repeat: true, forFocus: true } as const;
    const unbindDown = keymap.bind("down", () => move(1), options);
    const unbindUp = keymap.bind("up", () => move(-1), options);
    return () => {
      unbindDown();
      unbindUp();
    };
  });

  const row = (entry: Accessor<WorktreeEntryVm>, index: Accessor<number>) => (
    <View
      testID={`worktree-option-${entry().path}`}
      role="option"
      focusable
      accessibilityLabel={`${entry().branch || entry().head}, ${entry().path}`}
      accessibilityState={{ selected: index() === current() }}
      class={`flex-row items-center gap-3 px-3 py-2 rounded-(--radius-row) corner-squircle cursor-default select-none focus-visible:outline-2 focus-visible:outline-line-focus ${index() === current() ? "bg-fill-selected" : "hover:bg-fill-hover"}`}
      onPress={() => openEntry(entry())}
    >
      <Icon name="git-branch" size="md" tone="subtle" />
      <View class="flex-1 min-w-0 flex-col">
        <Text class="text-(--text-body) leading-[20px] font-medium text-fg">
          {entry().branch || entry().head || folderName(entry().path)}
        </Text>
        <Text class="text-(--text-label) leading-[16px] text-fg-subtle">{entry().path}</Text>
      </View>
      <Text class="shrink-0 text-(--text-label) text-fg-subtle">
        {entry().spaceId ? "Open now" : ""}
      </Text>
    </View>
  );

  return (
    <DialogBody
      title="Open worktree"
      titleTestID="worktree-picker-title"
      description={
        props.computerName()
          ? `Copies of ${props.repository()} on ${props.computerName()}`
          : `Copies of ${props.repository()}`
      }
      problem={failed() || props.picker().error || undefined}
      problemTestID="worktree-picker-error"
      close={{ testID: "worktree-picker-close", onPress: props.onClose }}
    >
      {() =>
        searches() ? (
          <SettingsInput
            testID="worktree-picker-filter-input"
            accessibilityLabel="Search by branch"
            icon="search"
            autoFocus
            autoCorrect={false}
            value={props.picker().query}
            placeholder="Search by branch"
            onChange={({ value }) => run({ type: "filterWorktrees", query: value })}
            onSubmit={() => openEntry(entries()[current()])}
          />
        ) : null
      }
      {() =>
        shows() === "none" ? (
          empty(
            `${props.repository()} has no worktrees yet`,
            "They will be listed here, one for each branch.",
            "New worktree…",
            () => run({ type: "setWorktreePickerMode", mode: "new" }),
          )
        ) : shows() === "noMatch" ? (
          empty(
            "No worktree with this name",
            "Create one for the branch you typed.",
            "Create worktree",
            () => run({ type: "enterWorktreeBranch", branch: query() }),
          )
        ) : (
          <View
            testID="worktree-picker-list"
            role="listbox"
            accessibilityLabel="Worktrees"
            class="-mx-2 -mt-2 flex-col gap-0.5"
          >
            <Each of={entries()} key={(entry) => entry.path}>
              {row}
            </Each>
          </View>
        )
      }
    </DialogBody>
  );
}

function empty(title: string, text: string, go: string, onPress: () => void) {
  return (
    <View testID="worktree-picker-empty" role="status" class="flex-col items-center px-6 pt-3 pb-1">
      <Text class="text-(--text-body) font-semibold text-fg">{title}</Text>
      <Text class="mt-0.5 mb-3.5 text-(--text-body) text-fg-muted">{text}</Text>
      <CapsuleButton
        size="lg"
        tone="primary"
        testID="worktree-picker-create"
        label={go}
        onPress={onPress}
      />
    </View>
  );
}
