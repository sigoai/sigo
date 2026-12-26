import {
  type Accessor,
  computed,
  effect,
  type Modifiers,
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
  AGENT_STATE_WORDS,
  AgentMark,
  BotMark,
  CutText,
  CutTooltip,
  FoldTail,
  foldTailLabel,
  Icon,
  IconButton,
  type SpaceIcon,
  SpaceMark,
  StateMark,
  Tooltip,
} from "../ui/index.ts";
import { canDelete, rowKeyAction, type SidebarRow } from "./sidebar-row.ts";

/** The row a command elsewhere is about: it scrolls into view, and may take the keyboard. */
export interface RevealedRow {
  readonly key: string;
  readonly focus: boolean;
}

export interface SidebarTreeRowProps {
  readonly row: Accessor<SidebarRow>;
  readonly renaming: Accessor<boolean>;
  /** One of the selected agents; `null` while none is. */
  readonly picked: Accessor<boolean | null>;
  /** The row clears it once it has come into view. */
  readonly revealed: Signal<RevealedRow | null>;
  /** True when the click selected the row, which then has the keyboard. */
  readonly onOpen: (row: SidebarRow, modifiers?: Modifiers) => boolean;
  readonly onFold: (row: SidebarRow, open: boolean) => void;
  readonly onAdd: (row: SidebarRow) => void;
  readonly onDelete: (row: SidebarRow) => void;
  readonly onRetry: (row: SidebarRow) => void;
  readonly onMenu: (row: SidebarRow, at: Point, view: ViewRef | null) => void;
  readonly onRename: (row: SidebarRow, name: string) => void;
  readonly onCancelRename: () => void;
}

/** Left inset by level. A Space is level with its computer: color and mark tell them apart. */
const LEVEL_INSET = [9, 9, 34, 34] as const;

/** A remote machine is one more computer to work on, so its row looks the same. */
const isComputer = (row: SidebarRow) =>
  row.target.kind === "computer" || row.target.kind === "machine";

function nameClass(row: SidebarRow): string {
  const { selected, unread } = row;
  let tone = "text-fg";
  if (row.off || isComputer(row)) tone = selected ? "text-fg-muted" : "text-fg-subtle";
  else if (!unread && (row.lead !== "" || (row.quiet && !selected))) tone = "text-fg-muted";
  const size = isComputer(row) ? "text-(--text-caption)" : "text-(--text-body)";
  return `flex-1 min-w-0 ${size} ${tone} ${unread ? "font-medium" : ""} select-none truncate`;
}

/** Never drawn: a row without an icon has no dots. */
const NO_ICON: SpaceIcon = { color: "label-gray", shape: "center" };

function RowIcon(props: { readonly row: Accessor<SidebarRow> }) {
  const spaceIcon = computed<SpaceIcon | null>(() => props.row().space?.icon ?? null);
  const hasDots = computed(() => spaceIcon() !== null);
  return (
    <View class="w-4 h-[18px] shrink-0 items-center justify-center">
      {() => {
        // The dots stay mounted while they start and stop, so the light does not jump.
        if (hasDots()) {
          return (
            <SpaceMark
              icon={spaceIcon() ?? NO_ICON}
              working={Boolean(props.row().space?.working)}
            />
          );
        }
        const { bot, icon, program } = props.row();
        if (bot) return <BotMark seed={bot.seed} tone={bot.tone} />;
        if (icon) {
          return <Icon name={icon} size={isComputer(props.row()) ? "sm" : "md"} tone="subtle" />;
        }
        return <AgentMark agent={program} size="md" fallback="agent" />;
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

/** What a row says at its right end: words, then what it hides or what the agent does. */
function RowEnd(props: { readonly row: Accessor<SidebarRow> }) {
  const row = props.row;
  const state = computed(() => row().state);
  const tail = computed(() => row().tail);
  const lender = computed(() => row().lender);
  return (
    <>
      {() =>
        lender() ? (
          <BotMark size="sm" seed={lender()?.seed ?? 0} tone={lender()?.tone ?? null} />
        ) : null
      }
      {() =>
        row().extra ? (
          <Text
            testID={`sidebar-extra-${row().key}`}
            class={`shrink-0 max-w-[120px] text-(--text-label) ${row().selected ? "text-fg-muted" : "text-fg-subtle"} select-none truncate`}
          >
            {() => row().extra}
          </Text>
        ) : null
      }
      {() =>
        tail() ? (
          <FoldTail
            testID={`sidebar-tail-${row().key}`}
            needs={tail()?.needs ?? 0}
            working={tail()?.working ?? 0}
          />
        ) : null
      }
      {() => {
        const mark = state();
        if (!mark) return null;
        const testID = `sidebar-mark-${row().key}`;
        // The label of the row says the state.
        return mark === "snoozed" ? (
          <Icon testID={testID} name="clock" size="sm" tone="subtle" class="-mr-px" />
        ) : (
          <StateMark testID={testID} state={mark} labelled class="mx-[3px]" />
        );
      }}
    </>
  );
}

function describe(row: SidebarRow): string {
  const { state, tail } = row;
  return [
    row.name,
    row.lead,
    state === "snoozed" ? "Reminder set" : state ? AGENT_STATE_WORDS[state] : "",
    row.unread ? "Unread" : "",
    row.lender?.label ?? "",
    row.space?.working ? AGENT_STATE_WORDS.working : "",
    tail ? foldTailLabel(tail.needs, tail.working) : "",
    row.extra,
  ]
    .filter(Boolean)
    .join(", ");
}

const wholeName = ({ lead, name }: SidebarRow) => (lead ? `${lead} · ${name}` : name);

/**
 * One row of the sidebar (`DeskShell.dc.html`, rules M3 and M4): a 16px mark, the name with the
 * place before it, and one thing at the right end. The `+` of a computer always shows; the one of
 * a Space shows while the pointer is on its row.
 */
export function SidebarTreeRow(props: SidebarTreeRowProps) {
  const hovered = signal(false);
  const leadCut = signal(false);
  const nameCut = signal(false);
  const view = signal<ViewRef | null>(null);
  const row = props.row;
  effect(() => {
    const target = props.revealed();
    const node = view();
    if (!node || target?.key !== untracked(row).key) return;
    node.reveal({ vertical: "nearest" });
    if (target.focus) node.focus();
    untracked(() => props.revealed.set(null));
  });
  // While several are selected, the one in front looks like the others.
  const selected = computed(() => props.picked() ?? row().selected);
  const level = computed(() => row().level);
  const computer = computed(() => isComputer(row()));
  const lead = computed(() => row().lead);
  const showAdd = computed(
    () => row().addLabel !== "" && !props.renaming() && (computer() || hovered()),
  );
  const showDelete = computed(() => {
    const { target } = row();
    if (!hovered() || props.renaming() || props.picked() !== null) return false;
    return target.kind === "agent" && canDelete(target.agent);
  });
  const showRetry = computed(() => row().retryLabel !== "" && !props.renaming() && hovered());

  return (
    <View
      ref={(node) => view.set(node)}
      testID={`sidebar-row-${row().key}`}
      role="button"
      accessible={true}
      focusable={true}
      accessibilityLabel={describe(row())}
      accessibilityState={{
        selected: selected(),
        ...(row().expanded !== null && { expanded: row().expanded === true }),
      }}
      tooltip={<CutTooltip cut={leadCut() || nameCut()} text={wholeName(row())} />}
      class={`relative shrink-0 pr-2.5 flex-row items-center rounded-(--radius-row) corner-squircle cursor-default select-none focus-visible:outline-2 focus-visible:outline-line-focus ${
        selected() ? "bg-fill-selected" : "hover:bg-fill-hover"
      }`}
      style={{
        height: computer() ? 26 : level() > 1 ? 28 : 30,
        paddingLeft: LEVEL_INSET[level()],
        columnGap: level() > 1 ? 8 : 9,
        marginBottom: row().last ? 4 : 0,
      }}
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
      onPress={(event) => {
        if (!props.renaming() && props.onOpen(row(), event.modifiers)) view()?.focus();
      }}
      onKeyDown={(event) => {
        if (props.renaming()) return;
        const action = rowKeyAction(event.key);
        if (action === "open") props.onOpen(row());
        else if (action) props.onFold(row(), action === "unfold");
      }}
      onContextMenu={(event) => props.onMenu(row(), event.pagePosition, view())}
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
          <View class="flex-1 min-w-0 flex-row items-center overflow-hidden">
            {() =>
              lead() ? (
                <>
                  <CutText
                    text={lead()}
                    class={`shrink-0 max-w-[104px] text-(--text-body) ${row().off ? "text-fg-subtle" : "text-fg"} select-none truncate`}
                    hovered={hovered()}
                    onCut={(cut) => leadCut.set(cut)}
                  />
                  <Text class="shrink-0 px-1 text-(--text-body) text-fg-subtle select-none">·</Text>
                </>
              ) : null
            }
            <CutText
              testID={`sidebar-name-${row().key}`}
              text={row().name}
              class={nameClass(row())}
              hovered={hovered()}
              onCut={(cut) => nameCut.set(cut)}
            />
          </View>
        )
      }
      {() =>
        (showAdd() && !computer()) || showDelete() || showRetry() ? null : <RowEnd row={row} />
      }
      {() =>
        showDelete() ? (
          <View class="-mr-1.5">
            <IconButton
              testID={`sidebar-delete-${row().key}`}
              icon="trash-2"
              size="sm"
              iconSize="sm"
              tone="muted"
              accessibilityLabel={`Delete ${row().name}`}
              tooltip={<Tooltip>Delete…</Tooltip>}
              onPress={() => props.onDelete(row())}
            />
          </View>
        ) : null
      }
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
          <View class={row().expanded === null ? "-mr-1.5" : "-ml-1.5 -mr-[7px]"}>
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
      {() =>
        row().expanded === null ? null : (
          <Icon name={row().expanded ? "chevron-down" : "chevron-right"} size="xs" tone="subtle" />
        )
      }
    </View>
  );
}
