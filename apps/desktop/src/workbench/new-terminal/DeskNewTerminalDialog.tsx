import { type Accessor, cleanup, computed, effect, keymap, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  type AgentAvailabilityVm,
  type LayoutShellSnapshot,
  type SidebarSpacesSliceVm,
  SigoLayout,
} from "sigo-native";

import { Dialog, Icon, IconButton, popupMenu, type DesktopMenuItem } from "../../ui/index.ts";
import {
  buildCreateTerminalIntent,
  buildProgramOptions,
  buildWhereOptions,
  defaultCommandForProgram,
  type NewTerminalPlacement,
  type NewTerminalProgramKey,
} from "./new-terminal-model.ts";

export interface DeskNewTerminalDialogProps {
  readonly open: Accessor<boolean>;
  readonly onOpenChange: (open: boolean) => void;
  readonly layout?: Accessor<LayoutShellSnapshot>;
  readonly sidebarSpaces?: Accessor<SidebarSpacesSliceVm>;
  readonly availability?: Accessor<AgentAvailabilityVm | null>;
  readonly onOpenNewWorktree?: () => void;
  readonly onSubmitIntent?: (intent: Record<string, unknown>) => Promise<void>;
}

const PLACEMENT_OPTIONS: readonly { readonly id: NewTerminalPlacement; readonly label: string }[] =
  [
    { id: "newTab", label: "On its own" },
    { id: "splitRight", label: "Split right" },
    { id: "splitBelow", label: "Split below" },
  ];

/** Centered floating `DeskNewTerminal` dialog (`DeskNewTerminal.dc.html`, `DU-012`, SIGO-1111). */
export function DeskNewTerminalDialog(props: DeskNewTerminalDialogProps) {
  const lastUsedProgram = signal<NewTerminalProgramKey>("claude");
  const selectedProgram = signal<NewTerminalProgramKey>("claude");
  const commandText = signal<string>(defaultCommandForProgram("claude"));
  const taskName = signal<string>("");
  const placement = signal<NewTerminalPlacement>("newTab");
  const selectedSpaceId = signal<string>("");
  const submitting = signal(false);
  const errorText = signal("");

  const whereOptions = computed(() =>
    buildWhereOptions(props.sidebarSpaces?.() ?? null, props.layout?.() ?? null),
  );

  const activeWhere = computed(() => {
    const list = whereOptions();
    const chosen = selectedSpaceId();
    const activeLayoutSpace = props.layout?.().activeSpaceId ?? "";
    return (
      list.find((item) => chosen.length > 0 && item.spaceId === chosen) ??
      list.find((item) => activeLayoutSpace.length > 0 && item.spaceId === activeLayoutSpace) ??
      list[0]
    );
  });

  const programOptions = computed(() =>
    buildProgramOptions(lastUsedProgram(), props.availability?.() ?? null),
  );

  // Reset transient error and sync active space when opening.
  let wasOpen = false;
  effect(() => {
    const isOpen = props.open();
    if (isOpen && !wasOpen) {
      errorText.set("");
      submitting.set(false);
      const activeId = props.layout?.().activeSpaceId ?? "";
      if (activeId.length > 0) {
        selectedSpaceId.set(activeId);
      }
    }
    wasOpen = isOpen;
  });

  const handleSelectProgram = (program: NewTerminalProgramKey) => {
    selectedProgram.set(program);
    commandText.set(defaultCommandForProgram(program));
    errorText.set("");
  };

  const handleOpenWhereMenu = () => {
    const options = whereOptions();
    const currentId = activeWhere()?.spaceId ?? "";
    const items: DesktopMenuItem[] = options.map((opt) => ({
      id: `where-${opt.spaceId || opt.spaceName}`,
      label: opt.worktreeName
        ? `${opt.computerName} / ${opt.spaceName} / ${opt.worktreeName}`
        : `${opt.computerName} / ${opt.spaceName}`,
      checked: opt.spaceId === currentId,
      onSelect: () => {
        selectedSpaceId.set(opt.spaceId);
      },
    }));
    void popupMenu(items, { menuId: "new-terminal-where" });
  };

  const handleNewWorktree = () => {
    props.onOpenChange(false);
    if (props.onOpenNewWorktree) {
      props.onOpenNewWorktree();
      return;
    }
    void SigoLayout.dispatch(JSON.stringify({ type: "openWorktreePicker", mode: "new" })).catch(
      () => {
        // Non-fatal when local core is disconnected.
      },
    );
  };

  const handleSubmit = async () => {
    if (submitting()) return;
    submitting.set(true);
    errorText.set("");
    const currentWhere = activeWhere();
    const intent = buildCreateTerminalIntent({
      spaceId: currentWhere?.spaceId ?? "",
      program: selectedProgram(),
      command: commandText(),
      taskName: taskName(),
      placement: placement(),
    });
    try {
      if (props.onSubmitIntent) {
        await props.onSubmitIntent(intent);
      } else {
        await SigoLayout.dispatch(JSON.stringify(intent));
      }
      lastUsedProgram.set(selectedProgram());
      taskName.set("");
      props.onOpenChange(false);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Could not create terminal.";
      errorText.set(message);
    } finally {
      submitting.set(false);
    }
  };

  const handleKeyPress = (event: { key: string; metaKey?: boolean }) => {
    if (event.key === "Escape") props.onOpenChange(false);
    else if (event.key === "Enter" && event.metaKey) void handleSubmit();
  };

  effect(() => {
    if (!props.open()) return;
    try {
      const unbind = keymap.bind("cmd+enter", () => void handleSubmit(), {
        when: "always",
        repeat: false,
        overFocused: true,
      });
      cleanup(() => unbind());
    } catch {
      // Non-fatal in headless environments without keymap registration.
    }
  });

  return (
    <Dialog
      open={props.open()}
      size="md"
      scrim
      closeOnEscape
      closeOnBackdropPress
      accessibilityLabel="New terminal"
      testID="desk-new-terminal-dialog"
      class="w-[560px] p-0 bg-surface-card border border-line-hair rounded-(--radius-panel) overflow-hidden"
      onOpenChange={({ open }) => props.onOpenChange(open)}
    >
      <View class="flex-col">
        <View class="flex-row items-center justify-between pt-[18px] pr-4 pb-1 pl-[22px]">
          <Text
            testID="desk-new-terminal-title"
            class="text-(--text-title) font-semibold text-fg select-none"
          >
            New terminal
          </Text>
          <IconButton
            icon="x"
            size="md"
            variant="ghost"
            accessibilityLabel="Close"
            testID="desk-new-terminal-close"
            class="rounded-(--radius-capsule) bg-fill-regular"
            onPress={() => props.onOpenChange(false)}
          />
        </View>

        <View class="flex-col gap-[18px] px-[22px] pt-3 pb-5">
          {/* Where */}
          <View class="flex-col gap-1.5">
            <Text class="text-(--text-label) font-medium text-fg-muted select-none">Where</Text>
            <View
              testID="desk-new-terminal-where"
              role="button"
              focusable
              accessibilityLabel="Select destination Space"
              class="h-[34px] flex-row items-center gap-2 pl-3.5 pr-3 rounded-(--radius-capsule) bg-fill-regular hover:bg-fill-hover cursor-default select-none"
              onPress={handleOpenWhereMenu}
            >
              {() => {
                const where = activeWhere();
                if (!where) return null;
                return (
                  <>
                    <Text class="text-(--text-label) text-fg-subtle">{where.computerName}</Text>
                    <Text class="text-(--text-body) text-fg-subtle">/</Text>
                    <View class="w-[18px] h-[18px] items-center justify-center rounded-(--radius-inner) bg-accent-dim">
                      <Text class="text-(--text-caption) font-semibold text-accent">
                        {where.tileLetter}
                      </Text>
                    </View>
                    <Text class="text-(--text-body) font-medium text-fg">{where.spaceName}</Text>
                    {where.worktreeName.length > 0 ? (
                      <>
                        <Text class="text-(--text-body) text-fg-subtle">/</Text>
                        <Text class="text-(--text-body) font-medium text-fg">
                          {where.worktreeName}
                        </Text>
                      </>
                    ) : null}
                    {where.branch.length > 0 ? (
                      <Text class="flex-1 text-(--text-label) text-fg-subtle truncate">
                        {where.branch}
                      </Text>
                    ) : (
                      <View class="flex-1" />
                    )}
                    <Icon name="chevron-down" size="xs" tone="subtle" />
                  </>
                );
              }}
            </View>
            <View class="flex-row items-center gap-1">
              <Text class="text-(--text-body-sm) text-fg-subtle select-none">or</Text>
              <View
                testID="desk-new-terminal-new-worktree"
                role="button"
                focusable
                accessibilityLabel="New worktree"
                class="cursor-default"
                onPress={handleNewWorktree}
              >
                <Text class="text-(--text-body-sm) font-medium text-accent underline">
                  New worktree
                </Text>
              </View>
              <Text class="text-(--text-body-sm) text-fg-subtle select-none">
                , giving this task its own branch
              </Text>
            </View>
          </View>

          {/* Program */}
          <View class="flex-col gap-1.5">
            <Text class="text-(--text-label) font-medium text-fg-muted select-none">Program</Text>
            <View
              role="radiogroup"
              accessibilityLabel="Program"
              testID="desk-new-terminal-program-group"
              class="flex-row gap-1.5"
            >
              <Each of={programOptions()} key={(opt) => opt.key}>
                {(opt) => (
                  <View
                    testID={`desk-new-terminal-program-${opt().key}`}
                    role="radio"
                    focusable={opt().available}
                    accessibilityLabel={
                      opt().subLabel ? `${opt().label}, ${opt().subLabel}` : opt().label
                    }
                    class={
                      selectedProgram() === opt().key
                        ? "flex-1 h-[52px] flex-col justify-center gap-0.5 px-3 rounded-(--radius-card) corner-squircle bg-fill-selected border-2 border-accent cursor-default select-none"
                        : opt().available
                          ? "flex-1 h-[52px] flex-col justify-center gap-0.5 px-3 rounded-(--radius-card) corner-squircle bg-fill-regular hover:bg-fill-hover cursor-default select-none"
                          : "flex-1 h-[52px] flex-col justify-center gap-0.5 px-3 rounded-(--radius-card) corner-squircle bg-fill-regular opacity-45 cursor-default select-none"
                    }
                    onPress={() => {
                      const current = opt();
                      if (current.available) handleSelectProgram(current.key);
                    }}
                  >
                    <Text class="text-(--text-body) font-medium text-fg">{opt().label}</Text>
                    {() =>
                      opt().subLabel.length > 0 ? (
                        <Text class="text-(--text-caption) text-fg-subtle">{opt().subLabel}</Text>
                      ) : null
                    }
                  </View>
                )}
              </Each>
            </View>
            <Input
              testID="desk-new-terminal-command-input"
              accessibilityLabel="Command"
              value={commandText()}
              placeholder="Command (optional for shell)"
              class="h-[34px] px-3.5 rounded-(--radius-capsule) bg-fill-regular text-(--text-label) text-fg font-mono"
              onChange={({ value }: { value: string }) => {
                commandText.set(value);
                errorText.set("");
              }}
              onKeyPress={handleKeyPress}
            />
          </View>

          <View class="flex-col gap-1.5">
            <View class="flex-row items-center gap-1.5">
              <Text class="text-(--text-label) font-medium text-fg-muted select-none">
                Task name
              </Text>
              <Text class="text-(--text-label) text-fg-subtle select-none">
                optional; the agent updates it itself
              </Text>
            </View>
            <Input
              testID="desk-new-terminal-task-name"
              accessibilityLabel="Task name"
              value={taskName()}
              placeholder="e.g. SIGO-23 implementation"
              class="h-[34px] px-3.5 rounded-(--radius-capsule) bg-fill-regular text-(--text-body) text-fg"
              onChange={({ value }: { value: string }) => taskName.set(value)}
              onKeyPress={handleKeyPress}
            />
          </View>

          <View class="flex-col gap-1.5">
            <Text class="text-(--text-label) font-medium text-fg-muted select-none">Place</Text>
            <View
              role="radiogroup"
              accessibilityLabel="Placement"
              testID="desk-new-terminal-place-group"
              class="h-[34px] flex-row gap-0.5 p-0.5 rounded-(--radius-capsule) bg-fill-segment"
            >
              {() =>
                PLACEMENT_OPTIONS.map((opt) => {
                  const isSelected = placement() === opt.id;
                  return (
                    <View
                      testID={`desk-new-terminal-place-${opt.id}`}
                      role="radio"
                      focusable
                      accessibilityLabel={opt.label}
                      class={
                        isSelected
                          ? "flex-1 items-center justify-center rounded-(--radius-capsule) bg-fill-segment-on cursor-default select-none"
                          : "flex-1 items-center justify-center rounded-(--radius-capsule) bg-transparent hover:bg-fill-hover cursor-default select-none"
                      }
                      onPress={() => placement.set(opt.id)}
                    >
                      <Text
                        class={
                          isSelected
                            ? "text-(--text-body) font-semibold text-fg"
                            : "text-(--text-body) text-fg-muted"
                        }
                      >
                        {opt.label}
                      </Text>
                    </View>
                  );
                })
              }
            </View>
          </View>

          {() =>
            errorText().length > 0 ? (
              <View
                testID="desk-new-terminal-error"
                role="alert"
                class="flex-row items-center gap-2 px-3 py-2 rounded-(--radius-row) bg-fill-regular border border-danger"
              >
                <Icon name="alert-circle" size="sm" tone="danger" />
                <Text class="flex-1 text-(--text-body-sm) text-danger">{errorText()}</Text>
              </View>
            ) : null
          }
        </View>

        {/* Footer */}
        <View class="flex-row items-center gap-2 px-[22px] pt-3.5 pb-[18px]">
          <Text class="flex-1 text-(--text-body-sm) text-fg-subtle select-none">
            Terminals run in the core and keep running when the window is closed
          </Text>
          <View
            testID="desk-new-terminal-cancel"
            role="button"
            focusable
            accessibilityLabel="Cancel"
            class="h-[34px] px-4 items-center justify-center rounded-(--radius-capsule) bg-fill-regular hover:bg-fill-hover cursor-default select-none"
            onPress={() => props.onOpenChange(false)}
          >
            <Text class="text-(--text-body) font-medium text-fg">Cancel</Text>
          </View>
          <View
            testID="desk-new-terminal-submit"
            role="button"
            focusable={!submitting()}
            accessibilityLabel="Create terminal"
            class={
              submitting()
                ? "h-[34px] px-4 flex-row items-center justify-center gap-2 rounded-(--radius-capsule) bg-fill-primary opacity-60 cursor-default select-none"
                : "h-[34px] px-4 flex-row items-center justify-center gap-2 rounded-(--radius-capsule) bg-fill-primary hover:opacity-90 cursor-default select-none"
            }
            onPress={() => {
              void handleSubmit();
            }}
          >
            <Text class="text-(--text-body) font-semibold text-fg-on-primary">Create</Text>
            <Text class="text-(--text-caption) text-fg-on-primary opacity-75">Cmd+Enter</Text>
          </View>
        </View>
      </View>
    </Dialog>
  );
}
