// The connections of a computer as one Bot uses them (board IOSConnectors `list` and its neighbours).
import {
  atStart,
  CONNECTION_STATE_COPY,
  connectionStateOf,
  formatGrantLevelLabel,
  type BotConnectionRow,
  type ConnectionState,
} from "@sigo/connectors/headless";
import { Pressable, Text, View } from "react-native";

import { useThemeColors } from "../../platform/theme/useThemeColors.ts";
import { Button, ConnectorMark, Icon, Skeleton } from "../../ui/index.ts";
import { SKELETON_AFTER_MS } from "../../ui/patterns/chat-thread/ChatEmpty.tsx";
import { useAfter } from "../../ui/patterns/chat-thread/useAfter.ts";
import {
  Group,
  Help,
  HOW_TO_ADD,
  PageActions,
  ROW_LINE,
  RowButton,
  SheetPage,
  type ConnectorsPlace,
} from "./sheet-parts.tsx";
import type { UnsavedChange } from "./use-connectors-flow.ts";

/** Why nothing can be changed now. */
export type ConnectorsUnreachable = "computer_offline" | "no_connection";

export interface ConnectorListProps {
  readonly place: ConnectorsPlace;
  /** Undefined until the computer has answered once. */
  readonly rows: readonly BotConnectionRow[] | undefined;
  readonly unreachable?: ConnectorsUnreachable | undefined;
  /** The list could not be read, and none was read before. */
  readonly unread?: boolean | undefined;
  /** Rows that are being turned on. */
  readonly turningOn?: ReadonlySet<string> | undefined;
  /** The row that could not be turned on, or off again with `Undo`. */
  readonly notSaved?: UnsavedChange | undefined;
  readonly onOpen: (row: BotConnectionRow) => void;
  readonly onTurnOn: (row: BotConnectionRow) => void;
  readonly onReconnect: (row: BotConnectionRow) => void;
  readonly onReview: (row: BotConnectionRow) => void;
  readonly onTryAgain: () => void;
  readonly onClose: () => void;
}

const NONE: ReadonlySet<string> = new Set();

export function ConnectorList({
  place,
  rows,
  unreachable,
  unread = false,
  turningOn = NONE,
  notSaved,
  onOpen,
  onTurnOn,
  onReconnect,
  onReview,
  onTryAgain,
  onClose,
}: ConnectorListProps) {
  const { botName, computerName } = place;
  if (unread && !rows && !unreachable)
    return (
      <SheetPage
        title="Connectors could not be loaded"
        lead={`${atStart(computerName)} did not answer. ${botName} is not affected.`}
        status
        onClose={onClose}
      >
        <PageActions>
          <Button full variant="primary" testID="connectors-try-again" onPress={onTryAgain}>
            Try again
          </Button>
        </PageActions>
      </SheetPage>
    );
  const on = rows?.filter(({ level }) => level !== "off") ?? [];
  // Nothing can be turned on while its computer is away.
  const off = unreachable ? [] : (rows?.filter(({ level }) => level === "off") ?? []);
  const rowOf = (row: BotConnectionRow, index: number, all: readonly BotConnectionRow[]) => {
    const { id } = row.connection;
    const state = connectionStateOf(row, unreachable !== undefined);
    return (
      <ConnectorListRow
        key={id}
        row={row}
        state={state}
        last={index === all.length - 1}
        phoneOffline={unreachable === "no_connection"}
        busy={turningOn.has(id)}
        problem={notSaved?.id === id ? unsavedText(notSaved, computerName) : undefined}
        onOpen={() => onOpen(row)}
        onAction={() => {
          if (row.level === "off") onTurnOn(row);
          else if (CONNECTION_STATE_COPY[state].fix === "Review") onReview(row);
          else onReconnect(row);
        }}
      />
    );
  };
  return (
    <SheetPage
      title="Connectors"
      lead={unreachable ? undefined : leadOf(place, rows, on.length)}
      onClose={onClose}
    >
      {unreachable && <Unreachable place={place} what={unreachable} onTryAgain={onTryAgain} />}
      {!rows && !unreachable && <Bones />}
      {on.length > 0 && <Group>{on.map(rowOf)}</Group>}
      {off.length > 0 && <Group label="Off">{off.map(rowOf)}</Group>}
      {rows && !unreachable && (
        <View className="mt-1.5">
          <Help>{HOW_TO_ADD}</Help>
        </View>
      )}
    </SheetPage>
  );
}

/** Says what was asked for: the row shows what it was before. */
export function unsavedText({ level, unsure }: UnsavedChange, computerName: string): string {
  const change = `turned ${level === "off" ? "off" : "on"}`;
  return unsure
    ? `${atStart(computerName)} did not reply. It may be ${change} already.`
    : `Not ${change}. ${atStart(computerName)} did not reply.`;
}

function leadOf(
  { botName, computerName }: ConnectorsPlace,
  rows: readonly BotConnectionRow[] | undefined,
  on: number,
): string {
  if (rows?.length === 0)
    return `${botName} has no connectors yet. With one it can read and change things in services like GitHub and Linear.`;
  if (rows && on === 0) return `${botName} uses none of them yet. Turn on what it needs.`;
  return `What ${botName} can use on ${computerName}.`;
}

/** Said once for all rows, which can be read and not changed. */
function Unreachable({
  place,
  what,
  onTryAgain,
}: {
  readonly place: ConnectorsPlace;
  readonly what: ConnectorsUnreachable;
  readonly onTryAgain: () => void;
}) {
  const [title, text] =
    what === "no_connection"
      ? ["No connection", "Connectors can be changed when this phone is back online."]
      : [
          `${atStart(place.computerName)} is offline`,
          "Wake it or turn it on. Its connectors can be changed when it is back.",
        ];
  return (
    <Group>
      <View testID="connectors-unreachable" className="items-start px-[18px] pb-[18px] pt-4">
        <Text accessibilityRole="header" className="text-title font-semibold text-fg">
          {title}
        </Text>
        <Text className="mb-3.5 mt-0.5 text-body text-fg-muted">{text}</Text>
        <RowButton label="Try again" testID="connectors-try-again" onPress={onTryAgain} />
      </View>
    </Group>
  );
}

const BONES = [
  { name: "w-[120px]", line: "w-[170px]" },
  { name: "w-[90px]", line: "w-[140px]" },
  { name: "w-[140px]", line: "w-[190px]" },
] as const;

function Bones() {
  const visible = useAfter(SKELETON_AFTER_MS, "connectors");
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel="Loading"
      testID="connectors-loading"
      className={visible ? "" : "opacity-0"}
    >
      <Group>
        {BONES.map(({ name, line }) => (
          <View key={name} className="min-h-[66px] flex-row items-center gap-3.5 px-[18px]">
            <Skeleton className="size-6 rounded-full" />
            <View className="gap-2.5">
              <Skeleton className={`h-3 rounded-full ${name}`} />
              <Skeleton className={`h-2.5 rounded-full ${line}`} />
            </View>
          </View>
        ))}
      </Group>
    </View>
  );
}

function ConnectorListRow({
  row,
  state,
  last,
  phoneOffline,
  busy,
  problem,
  onOpen,
  onAction,
}: {
  readonly row: BotConnectionRow;
  readonly state: ConnectionState;
  readonly last: boolean;
  /** Then nobody knows how the computer is. */
  readonly phoneOffline: boolean;
  readonly busy: boolean;
  readonly problem: string | undefined;
  readonly onOpen: () => void;
  readonly onAction: () => void;
}) {
  const colors = useThemeColors();
  const { label, fix } = CONNECTION_STATE_COPY[state];
  const off = row.level === "off";
  const offline = state === "offline";
  // The level stays in one piece when the line breaks.
  const level = off ? "" : formatGrantLevelLabel(row.level).replaceAll(" ", "\u00A0");
  const line = [row.account, level].filter(Boolean).join(" · ");
  const wrong = problem ?? (fix && !off ? label : undefined);
  const right = off || wrong !== undefined || phoneOffline ? undefined : label;
  // A service that this version does not list has nothing to sign in with.
  const fixes = fix === "Review" || row.entry || row.connection.serverUrl ? fix : undefined;
  const action = off ? (busy ? "Turning on…" : "Turn on") : fixes;
  const opens = !off && !offline;
  return (
    <View className="flex-row items-center gap-3.5 pl-[18px]">
      <ConnectorMark mark={row.entry?.mark} quiet={offline} />
      <View
        className={`min-h-[66px] min-w-0 flex-1 flex-row items-center gap-2.5 ${action ? "pr-2.5" : "pr-[18px]"} ${last ? "" : ROW_LINE}`}
      >
        <Pressable
          testID={`connector-${row.connection.id}`}
          accessible
          accessibilityRole={opens ? "button" : "text"}
          accessibilityLabel={[row.name, line, wrong ?? right].filter(Boolean).join(", ")}
          disabled={!opens}
          onPress={onOpen}
          className="min-w-0 flex-1 flex-row items-center gap-3 self-stretch py-[11px]"
        >
          <View className="min-w-0 flex-1 gap-px">
            <View className="flex-row items-baseline gap-2.5">
              <Text
                className={`min-w-0 flex-1 text-title ${offline ? "text-fg-muted" : "text-fg"}`}
              >
                {row.name}
              </Text>
              {right !== undefined && <Text className="text-body text-fg-muted">{right}</Text>}
            </View>
            {line !== "" && <Text className="text-body text-fg-muted">{line}</Text>}
            {wrong !== undefined && (
              <Text
                className={`text-body ${problem !== undefined || state === "expired" ? "text-danger" : "text-fg"}`}
              >
                {wrong}
              </Text>
            )}
          </View>
          {opens && !action && (
            <Icon accessible={false} name="chevron-forward" size={14} color={colors.fgMuted} />
          )}
        </Pressable>
        {action && !offline && (
          <RowButton
            label={action}
            accessibilityLabel={[`${action} ${row.name}`, row.account].filter(Boolean).join(", ")}
            disabled={busy}
            testID={`connector-action-${row.connection.id}`}
            onPress={onAction}
          />
        )}
      </View>
    </View>
  );
}
