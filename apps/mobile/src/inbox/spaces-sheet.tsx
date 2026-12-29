// The sheet behind the name at the top left of Terminals (board IOSSpaces, decision 0234): where things are, and what
// belongs to places: a new Space, another computer, Settings. A tap on a Space narrows the list to it.
import { Platform, Pressable, Text, useWindowDimensions, View } from "react-native";
import Svg, { Rect } from "react-native-svg";

import { useComputerRemoval } from "../account/use-computer-removal.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import {
  ActionMenu,
  Button,
  Icon,
  SheetScrollView,
  sheetBodyListMaxHeight,
  SpaceMark,
  StateMark,
  type IconName,
} from "../ui/index.ts";
import { useAfter } from "../ui/patterns/chat-thread/useAfter.ts";
import type { SpaceListGroup, SpaceListRow } from "./space-list.ts";

const SLOW_AFTER_MS = 10_000;
const SHAPES = [120, 156, 96] as const;
const FOOT = Platform.OS === "android" ? "min-h-[48px]" : "min-h-[46px]";
/** The width of the round button beside them. */
const ROUND =
  Platform.OS === "android" ? "w-[48px] shrink-0 self-center" : "w-[46px] shrink-0 self-center";
const ROW = `${FOOT} w-full flex-row items-center gap-[14px] px-[4px] py-[6px] active:opacity-60`;

export interface SpacesSheetProps {
  readonly service: URL;
  readonly groups: readonly SpaceListGroup[];
  /** The list of computers was not read yet. */
  readonly loading: boolean;
  /** How old the list is while the phone itself has no connection. */
  readonly note: string | undefined;
  /** The key of the Space that is in front; undefined shows them all. */
  readonly chosen: string | undefined;
  readonly creating: boolean;
  readonly onChoose: (key?: string, computerId?: string) => void;
  readonly onAccess: (computerId: string) => void;
  readonly onRetry: (computerId?: string) => void;
  /** Absent while no computer can take one. */
  readonly onNewSpace: (() => void) | undefined;
  readonly onAddComputer: () => void;
  readonly onSettings: () => void;
  /** It hangs from the switcher, on a wide screen. */
  readonly hanging?: boolean;
}

export function SpacesSheetBody(props: SpacesSheetProps) {
  const { groups, chosen, note, loading } = props;
  const { height } = useWindowDimensions();
  const colors = useThemeColors();
  const waiting = loading || (groups.length > 0 && groups.every((group) => group.loading));
  const slow = useAfter(SLOW_AFTER_MS, String(waiting));
  const heads = groups.length > 1;
  return (
    <View
      accessibilityViewIsModal
      accessibilityLabel="Choose a Space"
      className={`px-[16px] ${props.hanging ? "pb-[16px] pt-[12px]" : "pb-[8px] pt-[20px]"}`}
      testID="spaces-sheet"
    >
      <SheetScrollView style={{ maxHeight: sheetBodyListMaxHeight(height) }}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ selected: chosen === undefined }}
          accessibilityLabel="All Spaces"
          onPress={() => props.onChoose()}
          className={ROW}
          testID="spaces-sheet-all"
        >
          <AllMark color={colors.fgMuted} />
          <Name>All Spaces</Name>
          {chosen === undefined && <Tick />}
        </Pressable>
        {note !== undefined && <Said>{note}</Said>}
        {waiting && slow && (
          <>
            <Said>Your computers have not answered yet. Sigo keeps trying.</Said>
            <Button
              variant="secondary"
              size="large"
              className="mx-[4px] mb-[4px] mt-[12px]"
              onPress={() => props.onRetry()}
            >
              Try again
            </Button>
          </>
        )}
        {waiting && !slow && <Shapes />}
        {!waiting &&
          groups.map((group) => (
            <Group
              key={group.key}
              {...props}
              group={group}
              head={heads || group.rows.length === 0 || group.note !== ""}
            />
          ))}
      </SheetScrollView>
      <View className="flex-row flex-wrap gap-[8px] pt-[14px]">
        <FootButton
          label="New Space"
          busy={props.creating}
          onPress={props.onNewSpace}
          testID="spaces-sheet-new"
        />
        <FootButton
          label="Computer"
          accessibilityLabel="Add computer"
          onPress={props.onAddComputer}
          testID="spaces-sheet-computer"
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Settings"
          onPress={props.onSettings}
          className={`${FOOT} ${ROUND} items-center justify-center rounded-full bg-fill-regular active:opacity-60`}
          testID="spaces-sheet-settings"
        >
          <Icon accessible={false} name="settings-outline" size={21} color={colors.fg} />
        </Pressable>
      </View>
    </View>
  );
}

function Group({
  service,
  group,
  head,
  chosen,
  onChoose,
  onAccess,
  onRetry,
}: SpacesSheetProps & { readonly group: SpaceListGroup; readonly head: boolean }) {
  const { computer, access } = group;
  return (
    <View accessibilityLabel={group.name} testID={`spaces-sheet-group-${group.key}`}>
      {head && (
        <View className="flex-row items-center gap-[8px] px-[4px] pb-[2px] pt-[12px]">
          <Text
            accessibilityRole="header"
            numberOfLines={1}
            className="min-w-0 flex-1 text-body text-fg-muted"
          >
            {group.name}
          </Text>
          {group.note !== "" && <Text className="text-body text-fg-muted">{group.note}</Text>}
          {!computer.online && !group.machine && <Remove service={service} group={group} />}
        </View>
      )}
      {group.lost && (
        <View className="flex-row items-center gap-[12px] px-[4px] pb-[6px] pt-[4px]">
          <Text accessibilityLiveRegion="polite" className="flex-1 text-body text-fg-muted">
            This is what was here last. Sigo keeps trying.
          </Text>
          <Button variant="secondary" size="regular" onPress={() => onRetry(computer.id)}>
            Try again
          </Button>
        </View>
      )}
      {access !== undefined && !group.machine && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${access}, ${computer.name}`}
          onPress={() => onAccess(computer.id)}
          className={ROW}
          testID={`spaces-sheet-access-${computer.id}`}
        >
          <RowIcon name="lock-closed-outline" />
          <Name>{`Open ${computer.name}`}</Name>
          <RowIcon name="chevron-forward" />
        </Pressable>
      )}
      {group.loading && group.rows.length === 0 && <Shapes />}
      {!group.loading && !access && !group.off && group.rows.length === 0 && (
        <Said>No Space yet</Said>
      )}
      {group.rows.map((row) => (
        <SpaceRow
          key={row.key}
          row={row}
          off={group.off}
          on={row.key === chosen}
          onPress={() => onChoose(row.key, computer.id)}
        />
      ))}
    </View>
  );
}

function SpaceRow({
  row: { key, kind, name, index, behind, mark },
  off,
  on,
  onPress,
}: {
  readonly row: SpaceListRow;
  readonly off: boolean;
  readonly on: boolean;
  readonly onPress: () => void;
}) {
  const says = [
    name,
    behind > 0 && `${behind} behind`,
    off ? "offline" : mark === "needs" ? "needs you" : mark,
  ];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
      accessibilityLabel={says.filter(Boolean).join(", ")}
      onPress={onPress}
      className={`${ROW} ${kind === "worktree" ? "pl-[36px]" : ""}`}
      testID={`spaces-sheet-row-${key}`}
    >
      {kind === "space" ? (
        <SpaceMark index={index} quiet={off} size={22} />
      ) : (
        <RowIcon name={kind === "worktree" ? "git-branch-outline" : "terminal-outline"} />
      )}
      <Name quiet={off}>{name}</Name>
      {behind > 0 && (
        <Text className="text-body tabular-nums text-fg-muted">{`\u2193${behind}`}</Text>
      )}
      {mark === "needs" && (
        <View className="h-[9px] w-[9px] rounded-full bg-status-attention" testID="space-needs" />
      )}
      {mark === "working" && <StateMark state="working" />}
      {on && <Tick />}
    </Pressable>
  );
}

function Remove({ service, group }: { readonly service: URL; readonly group: SpaceListGroup }) {
  const { computer } = group;
  const removal = useComputerRemoval(service, computer);
  const colors = useThemeColors();
  if (!removal.ask || removal.removing) return null;
  return (
    // The target is larger than the line, so the heading keeps the height of its text.
    <View className="-my-[12px] -ml-[4px] -mr-[12px]">
      <ActionMenu
        title={computer.name}
        actions={[{ key: "remove", label: "Remove…", tone: "destructive" }]}
        onAction={removal.ask}
        testID={`spaces-sheet-more-${computer.id}`}
        accessibilityLabel={`More for ${computer.name}`}
      >
        <View className="h-[44px] w-[44px] items-center justify-center">
          <Icon accessible={false} name="ellipsis-horizontal" size={20} color={colors.fgMuted} />
        </View>
      </ActionMenu>
    </View>
  );
}

function FootButton({
  label,
  accessibilityLabel = label,
  busy = false,
  onPress,
  testID,
}: {
  readonly label: string;
  readonly accessibilityLabel?: string;
  readonly busy?: boolean;
  readonly onPress: (() => void) | undefined;
  readonly testID: string;
}) {
  const colors = useThemeColors();
  const disabled = busy || !onPress;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled, busy }}
      disabled={disabled}
      {...(onPress && { onPress })}
      className={`${FOOT} grow flex-row items-center justify-center gap-[6px] rounded-full bg-fill-regular px-[14px] active:opacity-60`}
      testID={testID}
    >
      <Icon
        accessible={false}
        name="add"
        size={18}
        color={disabled ? colors.fgDisabled : colors.fg}
      />
      <Text
        numberOfLines={1}
        className={`shrink text-body font-medium ${disabled ? "text-fg-disabled" : "text-fg"}`}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function Name({
  quiet = false,
  children,
}: {
  readonly quiet?: boolean;
  readonly children: string;
}) {
  return (
    <Text
      numberOfLines={1}
      className={`min-w-0 flex-1 text-title ${quiet ? "text-fg-muted" : "text-fg"}`}
    >
      {children}
    </Text>
  );
}

function Said({ children }: { readonly children: string }) {
  return (
    <Text
      accessibilityLiveRegion="polite"
      className="px-[4px] py-[6px] text-body text-fg-muted"
      testID="spaces-sheet-note"
    >
      {children}
    </Text>
  );
}

function Shapes() {
  return SHAPES.map((width) => (
    <View key={width} accessible={false} className={ROW}>
      <View className="h-[22px] w-[22px] rounded-[7px] bg-fill-strong" />
      <View className="h-[14px] rounded-full bg-fill-strong" style={{ width }} />
    </View>
  ));
}

function RowIcon({ name }: { readonly name: IconName }) {
  const colors = useThemeColors();
  return (
    <View className="w-[22px] items-center">
      <Icon accessible={false} name={name} size={20} color={colors.fgMuted} />
    </View>
  );
}

function Tick() {
  const colors = useThemeColors();
  return <Icon accessible={false} name="checkmark" size={20} color={colors.fg} />;
}

function AllMark({ color }: { readonly color: string }) {
  return (
    <Svg accessible={false} width={22} height={22} viewBox="0 0 24 24">
      {[4, 13.5].map((x) =>
        [4, 13.5].map((y) => (
          <Rect
            key={`${x}:${y}`}
            x={x}
            y={y}
            width={6.5}
            height={6.5}
            rx={1.8}
            fill="none"
            stroke={color}
            strokeWidth={1.8}
          />
        )),
      )}
    </Svg>
  );
}
