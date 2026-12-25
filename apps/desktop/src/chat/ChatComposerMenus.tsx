import { takeAgentCommand } from "@sigo/commands/agent";
import { type Accessor, computed, effect, keymap, type ListRef, signal, Text, View } from "nsh";

import { Icon, type IconName, List, Popover } from "../ui/index.ts";
import type { ChatCommand, ChatCommands } from "./chat-state.ts";
import { completionTrigger, matchingCommands } from "./completions.ts";

const MENU_ROW =
  "min-h-[28px] flex-row items-center gap-2 rounded-(--radius-inner) px-2 py-[5px] cursor-default";
/** Height of one command, and of as many as show at once. */
const COMMAND_HEIGHT = 28;
const COMMANDS_HEIGHT = 280;

export interface CommandMenu {
  readonly items: Accessor<readonly ChatCommand[]>;
  readonly selected: Accessor<number>;
  /** Puts the command into the field, or runs one that needs no more words. */
  readonly pick: (command: ChatCommand, how: "run" | "complete") => void;
  /** Picks the selected command; false while no list is open. */
  readonly pickSelected: (how: "run" | "complete") => boolean;
  readonly close: () => void;
}

export interface CommandMenuOptions {
  /** The field takes a message and has the keyboard. */
  readonly enabled: Accessor<boolean>;
  readonly draft: Accessor<string>;
  readonly read: () => Promise<ChatCommands>;
  readonly onWrite: (draft: string) => void;
  readonly onRun: (command: string) => void;
}

/** The agent's commands after `/` and its skills after `$`. The field keeps the keyboard. */
export function createCommandMenu(options: CommandMenuOptions): CommandMenu {
  const commands = signal<readonly ChatCommand[]>([]);
  /** Where the word starts that Esc closed the list for. */
  const closedAt = signal(-1);
  const choice = signal({ query: "", row: 0 });
  const trigger = computed(() => (options.enabled() ? completionTrigger(options.draft()) : null));
  const mark = computed(() => trigger()?.mark ?? "");
  // Read each time a list opens, so a new command or skill shows up.
  effect(() => {
    if (mark() === "") return;
    let over = false;
    void options.read().then(
      (list) => {
        if (!over && list.problem === null) commands.set(list.commands);
      },
      // Without a list there is no menu, and typing goes on.
      () => undefined,
    );
    return () => {
      over = true;
      closedAt.set(-1);
    };
  });
  const items = computed(() => {
    const word = trigger();
    return word && closedAt() !== word.start ? matchingCommands(commands(), word) : [];
  });
  const query = () => trigger()?.query ?? "";
  const selected = computed(() =>
    choice().query === query() ? Math.min(choice().row, items().length - 1) : 0,
  );
  const move = (step: number) => {
    const count = items().length;
    choice.set({ query: query(), row: (selected() + step + count) % count });
  };
  const pick: CommandMenu["pick"] = (command, how) => {
    const draft = options.draft();
    const start = trigger()?.start ?? 0;
    const taken = takeAgentCommand(command, how, draft, draft.length, { start });
    options.onWrite(taken.draft);
    if (taken.run !== undefined) options.onRun(taken.run);
  };
  const pickSelected: CommandMenu["pickSelected"] = (how) => {
    const command = items()[selected()];
    if (command) pick(command, how);
    return command !== undefined;
  };
  const isOpen = computed(() => items().length > 0);
  effect(() => {
    if (!isOpen()) return;
    const how = { when: "always", forFocus: true } as const;
    const unbind = [
      keymap.bind("down", () => move(1), { ...how, repeat: true }),
      keymap.bind("up", () => move(-1), { ...how, repeat: true }),
      keymap.bind("tab", () => void pickSelected("complete"), how),
    ];
    return () => {
      for (const stop of unbind) stop();
    };
  });
  return {
    items,
    selected,
    pick,
    pickSelected,
    close: () => closedAt.set(trigger()?.start ?? -1),
  };
}

export function ChatCommandList(props: { readonly menu: CommandMenu }) {
  const { menu } = props;
  const list = signal<ListRef | undefined>(undefined);
  /** The first row in view, so a key moves the list only when the choice leaves it. */
  let top = 0;
  effect(() => {
    const at = menu.selected() * COMMAND_HEIGHT;
    const height = COMMANDS_HEIGHT - COMMAND_HEIGHT;
    const next = Math.max(at - height, Math.min(top, at));
    if (next === top) return;
    top = next;
    list()?.scrollToOffset({ offset: next });
  });
  const skills = () => menu.items()[0]?.name.startsWith("$") ?? false;
  return (
    <View
      testID="chat-commands"
      role="listbox"
      accessibilityLabel={skills() ? "Skills" : "Commands"}
      class="absolute inset-x-0 bottom-full mb-1.5 rounded-(--radius-card) corner-squircle border border-line bg-surface-popover shadow-lg p-1"
    >
      <View style={{ height: Math.min(COMMANDS_HEIGHT, menu.items().length * COMMAND_HEIGHT) }}>
        <List
          class="flex-1"
          each={menu.items()}
          keyExtractor={(command) => command.name}
          estimatedItemSize={COMMAND_HEIGHT}
          ref={(ref) => list.set(ref)}
        >
          {(command, index) => (
            <View
              testID={`chat-command-${index()}`}
              role="option"
              accessibilityState={{ selected: index() === menu.selected() }}
              class={`h-[28px] ${MENU_ROW} ${index() === menu.selected() ? "bg-fill-strong" : "hover:bg-fill-hover"}`}
              onPress={() => menu.pick(command(), "run")}
            >
              <Text
                class={`${skills() ? "min-w-[128px]" : "min-w-[100px]"} shrink-0 font-mono text-(--text-body-sm) text-fg-on-popover select-none`}
              >
                {command().hint === "" ? command().name : `${command().name} ${command().hint}`}
              </Text>
              <Text
                class={`min-w-0 flex-1 truncate text-(--text-label) select-none ${index() === menu.selected() ? "text-fg-muted" : "text-fg-subtle"}`}
              >
                {command().description}
              </Text>
            </View>
          )}
        </List>
      </View>
    </View>
  );
}

/** The `+` at the start of the message field. */
export function ChatPlusMenu(props: {
  /** Only a message takes images and files. */
  readonly disabled: boolean;
  readonly onAddImage: () => void;
  readonly onAddFile: () => void;
}) {
  const open = signal(false);
  const item = (
    testID: string,
    icon: IconName,
    label: string,
    run: () => void,
    shortcut?: string,
  ) => (
    <View
      testID={testID}
      role="menuitem"
      accessibilityLabel={label}
      class={`${MENU_ROW} hover:bg-fill-strong focus-visible:bg-fill-strong focus-visible:outline-none`}
      focusable
      onPress={() => {
        open.set(false);
        run();
      }}
    >
      <Icon name={icon} size="sm" tone="muted" />
      <Text class="flex-1 text-(--text-body) text-fg-on-popover select-none">{label}</Text>
      {shortcut ? (
        <Text class="text-(--text-label) text-fg-subtle select-none">{shortcut}</Text>
      ) : null}
    </View>
  );
  return (
    <Popover
      open={open()}
      placement="top"
      align="start"
      offset={14}
      size="sm"
      class="w-[224px] p-1"
      testID="chat-plus-menu"
      onOpenChange={(event) => open.set(event.open)}
      trigger={
        <View
          testID="chat-composer-plus"
          role="button"
          accessibilityLabel="Add image or file"
          accessibilityState={{ expanded: open(), disabled: props.disabled }}
          class={`w-[30px] h-[30px] my-[1px] shrink-0 items-center justify-center rounded-(--radius-capsule) focus-visible:outline-2 focus-visible:outline-line-focus cursor-default ${props.disabled ? "opacity-45" : open() ? "bg-fill-regular" : "hover:bg-fill-hover"}`}
          onPress={() => {
            if (!props.disabled) open.set(!open());
          }}
        >
          <Icon name="plus" size="md" tone={open() ? "default" : "muted"} />
        </View>
      }
    >
      <View role="menu" accessibilityLabel="Add to the message">
        {item("chat-plus-image", "image", "Add image…", props.onAddImage)}
        {item("chat-plus-file", "file", "Add file", props.onAddFile, "@")}
      </View>
    </Popover>
  );
}
