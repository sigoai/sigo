import { type Accessor, computed, effect, signal, View } from "nsh";
import { type AgentAvailabilityVm, type SidebarSpacesSliceVm, SigoLayout } from "sigo-native";

import { placeMenu } from "../../sidebar/place-menu.ts";
import { computerName as nameOf, isGitCheckoutSpace } from "../../sidebar/spaces-model.ts";
import {
  AgentMark,
  type Choice,
  Choices,
  type DesktopMenuEntry,
  Dialog,
  DialogBody,
  MenuField,
  MoreButton,
  popupMenu,
  SettingsField,
  SettingsInput,
} from "../../ui/index.ts";
import {
  buildCreateTerminalIntent,
  missingAgents,
  missingAgentsHint,
  NEW_TERMINAL_AGENTS,
  type NewTerminalAgentKey,
  type NewTerminalPlacement,
  NO_AGENT,
} from "./new-terminal-model.ts";
import { resolvePlace } from "./new-terminal-place.ts";

export interface DeskNewTerminalDialogProps {
  readonly open: Accessor<boolean>;
  readonly onOpenChange: (open: boolean) => void;
  readonly sidebarSpaces?: Accessor<SidebarSpacesSliceVm>;
  /** Replaced by fixtures. */
  readonly availability?: () => Promise<AgentAvailabilityVm>;
  readonly onDispatch?: (intent: Record<string, unknown>) => Promise<void>;
}

/**
 * For choosing who works, where and, behind Options, what almost nobody changes
 * (`DeskNewTerminal`). `⌘T` opens a terminal at once, without this.
 */
export function DeskNewTerminalDialog(props: DeskNewTerminalDialogProps) {
  // Kept while the dialog is closed: what was used last is chosen already (rule D7).
  const lastAgent = signal<NewTerminalAgentKey>("claude");
  const availability = signal<AgentAvailabilityVm | null>(null);
  const pickedSpaceId = signal("");
  /** What the person typed. `null` until then: the command of the chosen agent. */
  const typedCommand = signal<string | null>(null);
  const name = signal("");
  const placement = signal<NewTerminalPlacement>("newTab");
  const showsOptions = signal(false);
  const starting = signal(false);
  const problem = signal("");

  const place = computed(() => resolvePlace(props.sidebarSpaces?.(), pickedSpaceId()));
  const computerName = () => nameOf(place()?.computer ?? { isSelf: true, name: "" });
  const missing = computed(() => {
    const environmentId = place()?.computer.environmentId;
    // What is installed is known for the computer in front only.
    const known = !environmentId || environmentId === props.sidebarSpaces?.().activeEnvironmentId;
    return missingAgents(known ? availability() : null);
  });
  const agent = computed(() => {
    const here = NEW_TERMINAL_AGENTS.filter((one) => !missing().includes(one));
    return here.find(({ key }) => key === lastAgent()) ?? here[0] ?? NO_AGENT;
  });
  const command = () => typedCommand() ?? agent().command;
  /** A split goes beside the pane in front, so only in the Space in front. */
  const canSplit = () => {
    const chosen = place()?.space.spaceId;
    return !chosen || chosen === props.sidebarSpaces?.().activeSpaceId;
  };
  const shownAs = () => (canSplit() ? placement() : "newTab");

  const dispatch = async (intent: Record<string, unknown>) => {
    if (props.onDispatch) await props.onDispatch(intent);
    else await SigoLayout.dispatch(JSON.stringify(intent));
  };

  let wasOpen = false;
  effect(() => {
    const isOpen = props.open();
    if (isOpen && !wasOpen) {
      pickedSpaceId.set("");
      typedCommand.set(null);
      name.set("");
      placement.set("newTab");
      showsOptions.set(false);
      problem.set("");
      (props.availability ?? (() => SigoLayout.agentAvailability()))().then(
        (found) => availability.set(found),
        () => {
          // Unknown: every agent is offered, and its terminal says when it is missing.
        },
      );
    }
    wasOpen = isOpen;
  });

  const openPlaces = () => {
    const spaces = props.sidebarSpaces?.();
    const front = resolvePlace(spaces, "")?.space;
    const items: DesktopMenuEntry[] = [
      ...placeMenu(spaces, place()?.space.spaceId, (spaceId) => {
        pickedSpaceId.set(spaceId);
        problem.set("");
      }),
    ];
    if (front && front.spaceId === spaces?.activeSpaceId && isGitCheckoutSpace(front)) {
      items.push(
        { type: "separator" },
        {
          id: "new-worktree",
          label: `New worktree of ${front.displayName}…`,
          icon: "git-branch",
          onSelect: () => {
            props.onOpenChange(false);
            dispatch({ type: "openWorktreePicker", mode: "new" }).catch(() => {
              // The window already says that the computer cannot be reached.
            });
          },
        },
      );
    }
    void popupMenu(items, { menuId: "new-terminal-where" });
  };

  const start = async () => {
    if (starting()) return;
    starting.set(true);
    problem.set("");
    try {
      await dispatch(
        buildCreateTerminalIntent({
          spaceId: place()?.space.spaceId ?? "",
          command: command(),
          name: name(),
          placement: shownAs(),
        }),
      );
      props.onOpenChange(false);
    } catch (error: unknown) {
      problem.set(
        error instanceof Error ? error.message : "The terminal did not start. Try again.",
      );
    } finally {
      starting.set(false);
    }
  };

  const agentChoices = (): readonly Choice<NewTerminalAgentKey>[] =>
    NEW_TERMINAL_AGENTS.map((one) => ({
      value: one.key,
      label: one.label,
      disabled: missing().includes(one),
      testID: `desk-new-terminal-program-${one.key}`,
    }));
  const placeChoices = (): readonly Choice<NewTerminalPlacement>[] => [
    { value: "newTab", label: "On its own", testID: "desk-new-terminal-place-newTab" },
    {
      value: "splitRight",
      label: "Split right",
      disabled: !canSplit(),
      testID: "desk-new-terminal-place-splitRight",
    },
    {
      value: "splitBelow",
      label: "Split down",
      disabled: !canSplit(),
      testID: "desk-new-terminal-place-splitBelow",
    },
  ];

  return (
    <Dialog
      open={props.open()}
      size="form"
      scrim
      closeOnEscape
      closeOnBackdropPress
      accessibilityLabel="New terminal"
      testID="desk-new-terminal-dialog"
      onOpenChange={({ open }) => props.onOpenChange(open)}
    >
      <DialogBody
        open={props.open()}
        title="New terminal"
        cancel={{ testID: "desk-new-terminal-cancel", onPress: () => props.onOpenChange(false) }}
        action={{
          testID: "desk-new-terminal-submit",
          label: agent().key === "shell" ? "Start terminal" : `Start ${agent().label}`,
          busy: starting() ? "Starting…" : undefined,
          onPress: () => void start(),
        }}
      >
        <SettingsField
          tight
          label="Start"
          helper={missingAgentsHint(missing(), computerName()) || undefined}
        >
          <Choices
            label="Start"
            options={agentChoices()}
            value={agent().key}
            mark={(one) => (
              <View style={one.disabled ? { opacity: 0.5, filter: "grayscale(1)" } : {}}>
                <AgentMark agent={one.value === "shell" ? null : one.value} size="lg" />
              </View>
            )}
            onChange={(key) => {
              lastAgent.set(key);
              typedCommand.set(null);
            }}
          />
        </SettingsField>
        <SettingsField
          tight
          label="Where"
          error={problem() || undefined}
          errorTestID="desk-new-terminal-error"
        >
          <MenuField
            testID="desk-new-terminal-where"
            icon="folder"
            value={place()?.space.displayName ?? computerName()}
            detail={place() ? computerName() : undefined}
            accessibilityLabel={`Where, ${place() ? `${place()?.space.displayName} on ` : ""}${computerName()}`}
            onPress={openPlaces}
          />
        </SettingsField>
        <MoreButton
          testID="desk-new-terminal-options"
          label="Options"
          open={showsOptions()}
          onPress={() => showsOptions.update((shown) => !shown)}
        />
        {() =>
          showsOptions() ? (
            <View class="-mt-2 flex-col gap-4">
              <SettingsField tight label="Name">
                <SettingsInput
                  testID="desk-new-terminal-task-name"
                  accessibilityLabel="Name"
                  value={name()}
                  placeholder={
                    agent().key === "shell"
                      ? "Named after what runs in it"
                      : `${agent().label} names it itself`
                  }
                  onChange={({ value }) => name.set(value)}
                  onSubmit={() => void start()}
                />
              </SettingsField>
              <SettingsField tight label="Command">
                <SettingsInput
                  testID="desk-new-terminal-command-input"
                  accessibilityLabel="Command"
                  mono
                  autoCorrect={false}
                  value={command()}
                  placeholder="Your shell"
                  onChange={({ value }) => typedCommand.set(value)}
                  onSubmit={() => void start()}
                />
              </SettingsField>
              <SettingsField tight label="Show it">
                <Choices
                  label="Show it"
                  options={placeChoices()}
                  value={shownAs()}
                  onChange={(next) => placement.set(next)}
                />
              </SettingsField>
            </View>
          ) : null
        }
      </DialogBody>
    </Dialog>
  );
}
