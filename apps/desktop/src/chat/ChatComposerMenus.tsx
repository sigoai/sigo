import { agentCommandSource, type AgentCommandWords } from "@sigo/commands/agent";
import {
  type Accessor,
  cleanup,
  computed,
  effect,
  type ListRef,
  signal,
  Text,
  untracked,
  View,
  type ViewRef,
} from "nsh";

import {
  CutText,
  glassClass,
  glassStyle,
  Icon,
  type IconName,
  List,
  Popover,
  Tooltip,
  WorkingText,
} from "../ui/index.ts";
import type { CommandMenu } from "./chat-commands.ts";
import type { ChatCommand } from "./chat-state.ts";

const MENU_ROW =
  "min-h-[28px] flex-row items-center gap-2 rounded-(--radius-inner) px-2 py-[5px] cursor-default";
/** Height of one command, of the name of a group with the space above it, and of the whole menu. */
const COMMAND_HEIGHT = 28;
const GROUP_HEIGHT = 26;
const GROUP_SPACE = 4;
const MENU_HEIGHT = 280;
/** Between the rows and the edge of the menu. */
const MENU_ROOM = 4;

/** One line of the list. Its place is known before it is drawn, so a key can move the list to it. */
interface MenuLine {
  readonly key: string;
  readonly top: number;
  readonly height: number;
  /** The name of a group; undefined for a command. */
  readonly group: string | undefined;
  readonly command: ChatCommand | undefined;
}

function menuLines(menu: CommandMenu): readonly MenuLine[] {
  const lines: MenuLine[] = [];
  let top = MENU_ROOM;
  const add = (line: Omit<MenuLine, "top">) => {
    lines.push({ ...line, top });
    top += line.height;
  };
  for (const { name, commands } of menu.groups()) {
    if (name !== undefined) {
      const height = GROUP_HEIGHT + (lines.length > 0 ? GROUP_SPACE : 0);
      add({ key: `group ${name}`, height, group: name, command: undefined });
    }
    for (const command of commands) {
      add({ key: command.name, height: COMMAND_HEIGHT, group: undefined, command });
    }
  }
  return lines;
}

/** The agent's commands and skills over the message field, or one line of words in their place. */
export function ChatCommandList(props: { readonly menu: CommandMenu }) {
  const { menu } = props;
  return (
    <View
      testID="chat-commands"
      class={`absolute inset-x-0 bottom-full mb-1.5 rounded-(--radius-card) corner-squircle ${glassClass("border border-line-overlay bg-surface-popover shadow-lg")}`}
      style={glassStyle()}
    >
      <If when={menu.words()} else={<CommandRows menu={menu} />}>
        {(words) => <CommandWords words={words} onRetry={menu.retry} />}
      </If>
    </View>
  );
}

function CommandWords(props: {
  readonly words: Accessor<AgentCommandWords>;
  readonly onRetry: () => void;
}) {
  const { words } = props;
  return (
    <View class="min-h-[36px] flex-row items-center gap-2 px-3 py-[9px]">
      <View role="status" accessibilityLiveRegion="polite" class="min-w-0 shrink">
        <If
          when={words().busy}
          else={<Text class="text-(--text-body) text-fg-muted">{words().text}</Text>}
        >
          <WorkingText class="text-(--text-body)" text={words().text} />
        </If>
      </View>
      <If when={words().retry}>
        <View
          testID="chat-commands-retry"
          role="button"
          accessibilityLabel="Try again"
          // The keyboard stays in the field, where Tab does the same.
          focusable={false}
          class="h-[24px] shrink-0 justify-center rounded-(--radius-capsule) bg-fill-regular px-2.5 hover:bg-fill-strong active:opacity-80 cursor-default"
          onPress={props.onRetry}
        >
          <Text class="text-(--text-label) text-fg select-none">Try again</Text>
        </View>
      </If>
    </View>
  );
}

function CommandRows(props: { readonly menu: CommandMenu }) {
  const { menu } = props;
  const list = signal<ListRef | undefined>(undefined);
  const lines = computed(() => menuLines(menu));
  const height = () => {
    const last = lines().at(-1);
    return Math.min(MENU_HEIGHT, last ? last.top + last.height + MENU_ROOM : 0);
  };

  // A key moves the list only when the choice leaves it, and as far as it has to.
  const selectedLine = computed(() =>
    menu.selected() === "" ? -1 : lines().findIndex(({ key }) => key === menu.selected()),
  );
  const from = computed(() => {
    const at = selectedLine();
    const line = lines()[at];
    // Without a highlighted row the list stands at its top.
    if (!line) return 0;
    // The first row of a group comes with the name of the group.
    const name = lines()[at - 1];
    return (name?.group === undefined ? line.top : name.top) - MENU_ROOM;
  });
  const to = computed(() => {
    const line = lines()[selectedLine()];
    return line ? line.top + line.height + MENU_ROOM : 0;
  });
  const reveal = async (view: ListRef, start: number, end: number) => {
    const at = await view.measureScrollPosition();
    if (!at) return;
    const top = (lines()[at.index]?.top ?? 0) + at.offset;
    const next = Math.min(start, Math.max(top, end - height()));
    if (Math.abs(next - top) > 0.5) view.scrollToOffset({ offset: next, animated: false });
  };
  effect(() => {
    const view = list();
    menu.typed();
    const [start, end] = [from(), to()];
    if (!view) return;
    // A list that is gone by then has nothing to move.
    void reveal(view, start, end).catch(() => undefined);
  });

  // Rows are drawn again for other commands, so what the pointer is on is kept here, and whether that is cut off and
  // the pointer has rested on it.
  const hovered = signal("");
  const cut = signal(false);
  const rested = signal("");
  return (
    <View
      role="listbox"
      accessibilityLabel={menu.label()}
      class="overflow-hidden rounded-(--radius-card)"
      style={{ height: height() }}
    >
      <List
        testID="chat-commands-list"
        class="flex-1"
        each={lines()}
        keyExtractor={(line) => line.key}
        estimatedItemSize={COMMAND_HEIGHT}
        contentStyle={{ padding: MENU_ROOM }}
        ref={(ref) => list.set(ref)}
      >
        {(line) => (
          <If
            when={line().command}
            else={
              <View
                role="header"
                accessibilityLabel={line().group ?? ""}
                class="justify-end px-2 pb-1"
                style={{ height: line().height }}
              >
                <Text class="text-(--text-label) font-medium text-fg-subtle select-none">
                  {line().group ?? ""}
                </Text>
              </View>
            }
          >
            {(command) => (
              <CommandRow
                command={command()}
                selected={command().name === menu.selected()}
                hovered={command().name === hovered()}
                explained={cut() && rested() === command().name}
                onCut={(isCut) => cut.set(isCut)}
                onRest={(rests) => {
                  if (rests) rested.set(command().name);
                  else if (rested() === command().name) rested.set("");
                }}
                onHover={(inside) => {
                  if (inside) hovered.set(command().name);
                  else if (hovered() === command().name) hovered.set("");
                }}
                onRow={menu.onRow}
                onPress={() => menu.pick(command(), "run")}
              />
            )}
          </If>
        )}
      </List>
    </View>
  );
}

/**
 * Tells which command the view of a cell draws, now and whenever the list gives the cell another one. The view is no
 * signal: a cell keeps the one it has.
 */
function tellView(props: {
  readonly command: ChatCommand;
  readonly onRow: CommandMenu["onRow"];
}): (mounted: ViewRef) => void {
  let view: ViewRef | undefined;
  const tell = (name: string | null) => {
    if (view) props.onRow(view, name);
  };
  effect(() => {
    const { name } = props.command;
    untracked(() => tell(name));
  });
  cleanup(() => tell(null));
  return (mounted) => {
    view = mounted;
    tell(untracked(() => props.command.name));
  };
}

/** Every read goes through `props`, because the list gives a cell other commands. */
function CommandRow(props: {
  readonly command: ChatCommand;
  readonly selected: boolean;
  readonly hovered: boolean;
  /** Its whole description stands beside it. */
  readonly explained: boolean;
  readonly onCut: (cut: boolean) => void;
  readonly onRest: (rests: boolean) => void;
  readonly onHover: (inside: boolean) => void;
  readonly onRow: CommandMenu["onRow"];
  readonly onPress: () => void;
}) {
  const setView = tellView(props);
  const quiet = () => (props.selected ? "text-fg-muted" : "text-fg-subtle");
  const source = () => agentCommandSource(props.command);
  return (
    <View
      ref={setView}
      testID={`chat-command-${props.command.name}`}
      role="option"
      focusable={false}
      accessibilityLabel={[props.command.name, source()].filter((part) => part !== "").join(", ")}
      accessibilityDescription={props.command.description}
      accessibilityState={{ selected: props.selected }}
      tooltip={
        <Tooltip
          placement="top"
          open={props.hovered && props.explained}
          onOpenChange={({ open }) => props.onRest(open)}
        >
          {props.command.description}
        </Tooltip>
      }
      class={`h-[28px] ${MENU_ROW} ${props.selected ? "bg-fill-strong" : "hover:bg-fill-hover"}`}
      onMouseEnter={() => props.onHover(true)}
      onMouseLeave={() => props.onHover(false)}
      onPress={props.onPress}
    >
      <View class="min-w-[196px] max-w-[60%] shrink-0 flex-row gap-1.5 overflow-hidden">
        {/* A long hint is cut before the name is. */}
        <Text class="max-w-full shrink-0 truncate font-mono text-(--text-label) text-fg-on-popover select-none">
          {props.command.name}
        </Text>
        <If when={props.command.hint !== ""}>
          <Text
            class={`min-w-0 shrink truncate font-mono text-(--text-label) select-none ${quiet()}`}
          >
            {props.command.hint}
          </Text>
        </If>
      </View>
      <Text class={`w-[56px] shrink-0 text-(--text-label) select-none ${quiet()}`}>{source()}</Text>
      <CutText
        text={props.command.description}
        class={`min-w-0 flex-1 truncate text-(--text-label) select-none ${quiet()}`}
        hovered={props.hovered}
        onCut={props.onCut}
      />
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
