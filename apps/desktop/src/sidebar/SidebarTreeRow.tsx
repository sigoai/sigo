import {
  type Accessor,
  computed,
  effect,
  type Point,
  type Signal,
  signal,
  Text,
  untracked,
  View,
  type ViewRef,
} from "nsh";
import { Input } from "nsh/base";

import {
  AgentMark,
  AttentionDot,
  BotMark,
  Icon,
  IconButton,
  StatusIndicator,
  Tooltip,
} from "../ui/index.ts";
import { rowKeyAction, type SidebarRow } from "./sidebar-row.ts";

/** The row a command elsewhere is about: it scrolls into view, and may take the keyboard. */
export interface RevealedRow {
  readonly key: string;
  readonly focus: boolean;
}

export interface SidebarTreeRowProps {
  readonly row: Accessor<SidebarRow>;
  readonly renaming: Accessor<boolean>;
  /** The row clears it once it has come into view. */
  readonly revealed: Signal<RevealedRow | null>;
  readonly onOpen: (row: SidebarRow) => void;
  readonly onFold: (row: SidebarRow, open: boolean) => void;
  readonly onAdd: (row: SidebarRow) => void;
  readonly onRetry: (row: SidebarRow) => void;
  readonly onMenu: (row: SidebarRow, at: Point) => void;
  readonly onRename: (row: SidebarRow, name: string) => void;
  readonly onCancelRename: () => void;
}

/** Left inset by level: Home, a Bot, a computer or a pinned agent; a Space; an agent; a helper. */
const LEVEL_INSET = [9, 21, 43, 61] as const;

function nameClass(row: SidebarRow): string {
  const { kind } = row.target;
  const quiet = kind === "agent" || kind === "newBot";
  const tone = row.off
    ? "text-fg-subtle"
    : !quiet || row.selected || row.unread
      ? "text-fg"
      : "text-fg-muted";
  const weight =
    kind === "computer" ? "font-semibold" : kind === "bot" || row.unread ? "font-medium" : "";
  return `flex-1 text-(--text-body) ${tone} ${weight} select-none truncate`;
}

function RowIcon(props: { readonly row: Accessor<SidebarRow> }) {
  return (
    <View class="w-4 h-[18px] shrink-0 items-center justify-center">
      {() => {
        const row = props.row();
        if (row.target.kind === "bot") {
          return <BotMark tone={row.off ? null : row.target.bot.avatarTone} />;
        }
        if (row.icon) {
          const strong = row.target.kind === "computer" && !row.off;
          return <Icon name={row.icon} size="md" tone={strong ? "default" : "subtle"} />;
        }
        return (
          <AgentMark agent={row.program} size="md" fallback={row.program ? "agent" : "shell"} />
        );
      }}
    </View>
  );
}

function RenameField(props: {
  readonly name: string;
  readonly onCommit: (name: string) => void;
  readonly onCancel: () => void;
}) {
  const draft = signal(props.name);
  const composing = signal(false);
  const commit = () => {
    if (composing()) return;
    const next = draft().trim();
    if (next && next !== props.name) props.onCommit(next);
    else props.onCancel();
  };
  return (
    <Input
      testID="sidebar-rename-input"
      accessibilityLabel={`Rename ${props.name}`}
      value={draft()}
      autoFocus={true}
      selectTextOnFocus={true}
      submitBehavior="submit"
      class="flex-1 h-[24px] -ml-1.5 px-1.5 bg-fill-regular text-(--text-body) text-fg rounded-(--radius-inner)"
      onChange={(event) => draft.set(event.value)}
      onCompositionChange={(event) => composing.set(event.composing)}
      onSubmit={commit}
      onKeyDown={(event) => {
        if (event.key === "Escape") props.onCancel();
      }}
      onFocusOut={commit}
    />
  );
}

/** What sits at the right end of a row: its words, then one mark (decision 0168). */
function RowEnd(props: { readonly row: Accessor<SidebarRow> }) {
  const row = props.row;
  return (
    <>
      {() =>
        row().extra ? (
          <Text
            testID={`sidebar-extra-${row().key}`}
            class="shrink-0 max-w-[110px] text-(--text-label) text-fg-subtle select-none truncate"
          >
            {row().extra}
          </Text>
        ) : null
      }
      {() => {
        const { mark, key, expanded } = row();
        // An open row shows what it holds, so its own mark would say it twice.
        if (!mark || expanded === true) return null;
        const testID = `sidebar-mark-${key}`;
        if (mark === "needs") return <AttentionDot testID={testID} class="mx-[2.5px]" />;
        if (mark === "snoozed") {
          return (
            <Icon
              testID={testID}
              name="clock"
              size="sm"
              tone="subtle"
              accessibilityLabel="Reminder set"
            />
          );
        }
        return (
          <View class="w-3 h-3 shrink-0 items-center justify-center">
            <StatusIndicator testID={testID} state="In progress" quiet />
          </View>
        );
      }}
    </>
  );
}

/**
 * One row of the sidebar list (`DeskShell.dc.html`): 30px, a 16px icon, the name, and one thing
 * at the right end. Indentation, weight and color carry the levels; there are no guide lines.
 */
export function SidebarTreeRow(props: SidebarTreeRowProps) {
  const hovered = signal(false);
  const row = props.row;
  const view = signal<ViewRef | undefined>(undefined);
  effect(() => {
    const target = props.revealed();
    const node = view();
    if (!node || target?.key !== untracked(row).key) return;
    node.reveal({ vertical: "nearest" });
    if (target.focus) node.focus();
    untracked(() => props.revealed.set(null));
  });
  const selected = computed(() => row().selected);
  const level = computed(() => row().level);
  const showAdd = computed(
    () => row().addLabel !== "" && !props.renaming() && (row().expanded === true || hovered()),
  );
  const showRetry = computed(() => row().retryLabel !== "" && !props.renaming() && hovered());
  const description = computed(() => {
    const { mark, extra, unread, target } = row();
    const state =
      mark === "needs" ? "needs you" : mark === "work" ? "in progress" : unread ? "unread" : "";
    const detail = target.kind === "home" ? (extra ? `${extra} waiting` : "") : extra;
    return [row().name, state, detail].filter(Boolean).join(", ");
  });

  return (
    <View
      ref={(node: ViewRef) => view.set(node)}
      testID={`sidebar-row-${row().key}`}
      role="button"
      accessible={true}
      focusable={true}
      accessibilityLabel={description()}
      accessibilityState={{
        selected: selected(),
        ...(row().expanded !== null && { expanded: row().expanded === true }),
      }}
      tooltip={<Tooltip>{() => row().tip}</Tooltip>}
      class={
        selected()
          ? "relative h-[30px] shrink-0 pr-2.5 flex-row items-center bg-fill-selected rounded-(--radius-row) corner-squircle cursor-default select-none focus-visible:outline-2 focus-visible:outline-line-focus"
          : "relative h-[30px] shrink-0 pr-2.5 flex-row items-center hover:bg-fill-hover rounded-(--radius-row) corner-squircle cursor-default select-none focus-visible:outline-2 focus-visible:outline-line-focus"
      }
      style={{
        paddingLeft: LEVEL_INSET[level()],
        columnGap: level() > 1 ? 8 : 9,
        marginBottom: row().last ? 5 : 0,
      }}
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
      onPress={() => {
        if (!props.renaming()) props.onOpen(row());
      }}
      onKeyDown={(event) => {
        if (props.renaming()) return;
        const action = rowKeyAction(event.key);
        if (action === "open") props.onOpen(row());
        else if (action) props.onFold(row(), action === "unfold");
      }}
      onContextMenu={(event) => props.onMenu(row(), event.pagePosition)}
    >
      <RowIcon row={row} />
      {() =>
        props.renaming() ? (
          <RenameField
            name={row().name}
            onCommit={(name) => props.onRename(row(), name)}
            onCancel={props.onCancelRename}
          />
        ) : (
          <Text testID={`sidebar-name-${row().key}`} class={nameClass(row())}>
            {() => row().name}
          </Text>
        )
      }
      {() => (showAdd() || showRetry() ? null : <RowEnd row={row} />)}
      {() =>
        showRetry() ? (
          <View class="-mr-1.5">
            <IconButton
              testID={`sidebar-retry-${row().key}`}
              icon="refresh-cw"
              size="sm"
              iconSize="sm"
              tone="subtle"
              accessibilityLabel={row().retryLabel}
              tooltip={<Tooltip>{() => row().retryLabel}</Tooltip>}
              onPress={() => props.onRetry(row())}
            />
          </View>
        ) : null
      }
      {() =>
        showAdd() ? (
          <View class="-mr-1.5">
            <IconButton
              testID={`sidebar-add-${row().key}`}
              icon="plus"
              size="sm"
              iconSize="sm"
              tone="subtle"
              disabled={row().addOff}
              accessibilityLabel={row().addLabel}
              tooltip={<Tooltip>{() => row().addLabel}</Tooltip>}
              onPress={() => props.onAdd(row())}
            />
          </View>
        ) : null
      }
    </View>
  );
}
