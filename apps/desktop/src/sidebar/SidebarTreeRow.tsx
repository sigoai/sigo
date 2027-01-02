import { helperFoldLabel } from "@sigo/commands/agent-groups";
import {
  type Accessor,
  computed,
  effect,
  type Modifiers,
  type Point,
  reduceMotion,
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
import { opensOnPressDown } from "./sidebar-open-row.ts";
import { rowKeyAction, type SidebarRow, withoutState } from "./sidebar-row.ts";

/** The row a command elsewhere is about: it scrolls into view, and may take the keyboard. */
export interface RevealedRow {
  readonly key: string;
  readonly focus: boolean;
}

export interface SidebarTreeRowProps {
  readonly row: Accessor<SidebarRow>;
  /** It is what the work area shows. */
  readonly front: Accessor<boolean>;
  readonly renaming: Accessor<boolean>;
  /** One of the selected agents; `null` while none is. */
  readonly picked: Accessor<boolean | null>;
  /** The row clears it once it has come into view. */
  readonly revealed: Signal<RevealedRow | null>;
  /** True when the click selected the row, which then has the keyboard. */
  readonly onOpen: (row: SidebarRow, modifiers?: Modifiers) => boolean;
  readonly onFold: (row: SidebarRow, open: boolean) => void;
  readonly onAdd: (row: SidebarRow) => void;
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

function nameClass(row: SidebarRow, front: boolean): string {
  const { unread } = row;
  let tone = "text-fg";
  if (row.off || isComputer(row)) tone = front ? "text-fg-muted" : "text-fg-subtle";
  else if (!unread && (row.lead !== "" || (row.quiet && !front))) tone = "text-fg-muted";
  const size = isComputer(row) ? "text-(--text-caption)" : "text-(--text-body)";
  return `flex-1 min-w-0 ${size} ${tone} ${unread ? "font-medium" : ""} select-none truncate`;
}

/** Never drawn: a row without an icon has no dots. */
const NO_ICON: SpaceIcon = { color: "label-gray", shape: "center" };

const isBotAtWork = ({ target, state }: SidebarRow) => target.kind === "bot" && state === "working";

function RowIcon(props: { readonly row: Accessor<SidebarRow> }) {
  const spaceIcon = computed<SpaceIcon | null>(() => props.row().space?.icon ?? null);
  const hasDots = computed(() => spaceIcon() !== null);
  // One by one, so that a row whose time or state changed keeps its mark.
  const bot = computed(() => props.row().bot);
  const hasBot = computed(() => bot() !== null);
  const icon = computed(() => props.row().icon);
  const program = computed(() => props.row().program);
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
        // So does the disc of a Bot. Only its own row moves, not an agent that works for it (decision 0269).
        if (hasBot()) {
          return (
            <BotMark
              seed={bot()?.seed ?? 1}
              tone={bot()?.tone ?? null}
              working={isBotAtWork(props.row())}
              row={bot()?.row ?? 0}
            />
          );
        }
        const name = icon();
        if (name) {
          return <Icon name={name} size={isComputer(props.row()) ? "sm" : "md"} tone="subtle" />;
        }
        return <AgentMark agent={program()} size="md" fallback="agent" />;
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
function RowEnd(props: { readonly row: Accessor<SidebarRow>; readonly front: Accessor<boolean> }) {
  const row = props.row;
  // One thing moves in a row: the dots of a Bot that works. When they stand still its mark is here (decision 0269).
  const state = computed(() => (isBotAtWork(row()) && !reduceMotion() ? null : row().state));
  return (
    <>
      <If when={row().lender}>
        {(lender) => <BotMark size="sm" seed={lender().seed} tone={lender().tone} />}
      </If>
      <If when={row().extra}>
        {(extra) => (
          <Text
            testID={`sidebar-extra-${row().key}`}
            class={`shrink-0 max-w-[120px] text-(--text-label) ${props.front() ? "text-fg-muted" : "text-fg-subtle"} select-none truncate`}
          >
            {extra()}
          </Text>
        )}
      </If>
      <If when={row().tail}>
        {(tail) => (
          <FoldTail
            testID={`sidebar-tail-${row().key}`}
            needs={tail().needs}
            working={tail().working}
          />
        )}
      </If>
      {() => {
        const mark = state();
        if (!mark) return null;
        const testID = `sidebar-mark-${untracked(row).key}`;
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
 * a Space shows while the pointer is on its row. An agent keeps its time and state there: it is
 * deleted from its menu.
 */
export function SidebarTreeRow(props: SidebarTreeRowProps) {
  const hovered = signal(false);
  const leadCut = signal(false);
  const nameCut = signal(false);
  const view = signal<ViewRef | null>(null);
  /** The press that is held already opened the row. */
  const opened = signal(false);
  const row = computed(() =>
    props.front() && props.row().target.kind === "space" ? withoutState(props.row()) : props.row(),
  );
  effect(() => {
    const target = props.revealed();
    const node = view();
    if (!node || target?.key !== untracked(row).key) return;
    node.reveal({ vertical: "nearest" });
    if (target.focus) node.focus();
    untracked(() => props.revealed.set(null));
  });
  // While several are selected, the one in front looks like the others.
  const selected = computed(() => props.picked() ?? props.front());
  const level = computed(() => row().level);
  const computer = computed(() => isComputer(row()));
  /** A click on an agent opens it, so its helpers fold with a button of their own. */
  const foldsHelpers = computed(() => row().target.kind === "agent" && row().expanded !== null);
  const foldLabel = computed(() => helperFoldLabel(row().expanded === true));
  const lead = computed(() => row().lead);
  const showAdd = computed(
    () => row().addLabel !== "" && !props.renaming() && (computer() || hovered()),
  );
  const showRetry = computed(() => row().retryLabel !== "" && !props.renaming() && hovered());
  /** A button is where the end of the row was. */
  const covered = computed(() => (showAdd() && !computer()) || showRetry());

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
      onPressDown={({ modifiers, clickCount }) => {
        const several = modifiers.platform || modifiers.shift;
        opened.set(clickCount === 1 && !several && !props.renaming() && opensOnPressDown(row()));
        if (opened()) props.onOpen(row(), modifiers);
      }}
      onPress={({ modifiers, clickCount }) => {
        // Assistive technology presses without a button that goes down.
        if (opened() && clickCount > 0) return;
        if (!props.renaming() && props.onOpen(row(), modifiers)) view()?.focus();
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
              class={nameClass(row(), props.front())}
              hovered={hovered()}
              onCut={(cut) => nameCut.set(cut)}
            />
          </View>
        )
      }
      {() =>
        foldsHelpers() && !props.renaming() ? (
          <View class="-mx-1.5">
            <IconButton
              testID={`sidebar-fold-${row().key}`}
              icon={row().expanded ? "chevron-down" : "chevron-right"}
              size="sm"
              iconSize="xs"
              tone="subtle"
              accessibilityLabel={foldLabel()}
              tooltip={<Tooltip>{() => foldLabel()}</Tooltip>}
              onPress={() => props.onFold(row(), row().expanded !== true)}
            />
          </View>
        ) : null
      }
      {() => (covered() ? null : <RowEnd row={row} front={props.front} />)}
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
      <If when={row().expanded !== null && !foldsHelpers()}>
        <Icon name={row().expanded ? "chevron-down" : "chevron-right"} size="xs" tone="subtle" />
      </If>
    </View>
  );
}
