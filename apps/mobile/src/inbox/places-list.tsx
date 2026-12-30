// Where things are (board IOSSpaces): what stands behind the first pages of the phone, and in the panel under the title
// on a wide screen. A tap on a Space narrows Terminals to it. The person at its foot is the way to Settings.
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Rect } from "react-native-svg";

import { useComputerRemoval } from "../account/use-computer-removal.ts";
import { useElevations } from "../platform/theme/elevation.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import {
  ActionMenu,
  Button,
  Icon,
  PersonMark,
  sheetBodyListMaxHeight,
  SkeletonList,
  SpaceMark,
  StateMark,
  type IconName,
} from "../ui/index.ts";
import { useAfter } from "../ui/patterns/chat-thread/useAfter.ts";
import type { SpaceListGroup, SpaceListRow } from "./space-list.ts";

const SLOW_AFTER_MS = 10_000;
const SHAPES = [120, 156, 96] as const;
const ROW = `${Platform.OS === "android" ? "min-h-[48px]" : "min-h-[46px]"} w-full flex-row items-center gap-[13px] rounded-[16px] px-[14px] py-[6px] active:opacity-60`;
/** The person at the foot, and the room that the list leaves for them. */
const FOOT = 60;
const FOOT_GAP = 16;

export interface PlacesListProps {
  readonly service: URL;
  readonly groups: readonly SpaceListGroup[];
  /** The list of computers was not read yet. */
  readonly loading: boolean;
  /** How old the list is while the phone itself has no connection. */
  readonly note: string | undefined;
  /** The key of the Space in front, or `all`. Undefined marks no row: the page in front is not narrowed to one. */
  readonly chosen: string | undefined;
  readonly creating: boolean;
  readonly name: string;
  readonly onChoose: (key?: string, computerId?: string) => void;
  readonly onAccess: (computerId: string) => void;
  readonly onRetry: (computerId?: string) => void;
  /** Absent while no computer can take one. */
  readonly onNewSpace: (() => void) | undefined;
  readonly onAddComputer: () => void;
  readonly onSettings: () => void;
  readonly onAccounts: () => void;
  /** It hangs from the title, on a wide screen. */
  readonly hanging?: boolean;
}

export function PlacesList(props: PlacesListProps) {
  const { hanging = false } = props;
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const bottom = Math.max(insets.bottom - 8, FOOT_GAP);
  if (hanging)
    return (
      <View
        accessibilityViewIsModal
        accessibilityLabel="Spaces"
        className="gap-[12px] p-[12px]"
        testID="places"
      >
        <ScrollView style={{ maxHeight: sheetBodyListMaxHeight(height) }}>
          <Rows {...props} />
        </ScrollView>
        <PersonFoot {...props} />
      </View>
    );
  return (
    <View accessibilityLabel="Spaces" className="flex-1 px-[12px]" testID="places">
      <ScrollView
        contentContainerStyle={{
          paddingTop: insets.top + 3,
          paddingBottom: bottom + FOOT + FOOT_GAP,
        }}
        showsVerticalScrollIndicator={false}
      >
        <Rows {...props} />
      </ScrollView>
      <View className="absolute inset-x-[12px]" style={{ bottom }}>
        <PersonFoot {...props} />
      </View>
    </View>
  );
}

function Rows(props: PlacesListProps) {
  const { groups, chosen, note, loading } = props;
  const colors = useThemeColors();
  const waiting = loading || (groups.length > 0 && groups.every((group) => group.loading));
  const slow = useAfter(SLOW_AFTER_MS, String(waiting));
  const heads = groups.length > 1;
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ selected: chosen === "all" }}
        accessibilityLabel="All Spaces"
        onPress={() => props.onChoose()}
        className={`${ROW} ${chosen === "all" ? "bg-fill-selected" : ""}`}
        testID="places-all"
      >
        <AllMark color={colors.fg} />
        <Name>All Spaces</Name>
      </Pressable>
      {note !== undefined && <Said>{note}</Said>}
      {waiting && slow && (
        <>
          <Said>Your computers have not answered yet. Sigo keeps trying.</Said>
          <Button
            variant="secondary"
            size="large"
            className="mx-[14px] mb-[4px] mt-[12px]"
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
      <View className="pt-[14px]">
        <AddRow
          label="New Space"
          busy={props.creating}
          onPress={props.onNewSpace}
          testID="places-new"
        />
        <AddRow label="Add computer" onPress={props.onAddComputer} testID="places-computer" />
      </View>
    </>
  );
}

/** Holding it lists the accounts, as a shortcut to `Switch account…` in Settings. */
function PersonFoot({
  name,
  hanging = false,
  onSettings,
  onAccounts,
}: Pick<PlacesListProps, "name" | "hanging" | "onSettings" | "onAccounts">) {
  const colors = useThemeColors();
  const elevations = useElevations();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${name}, account and settings`}
      accessibilityActions={[{ name: "accounts", label: "Switch account" }]}
      onAccessibilityAction={({ nativeEvent }) =>
        nativeEvent.actionName === "accounts" && onAccounts()
      }
      onPress={onSettings}
      onLongPress={onAccounts}
      className={`h-[60px] flex-row items-center gap-[12px] rounded-full pl-[10px] pr-[16px] active:opacity-60 ${hanging ? "bg-fill-regular" : "border-line-glass bg-surface-card"}`}
      style={hanging ? undefined : [styles.foot, { boxShadow: elevations.overlay }]}
      testID="places-person"
    >
      <PersonMark name={name} size={40} />
      <Text numberOfLines={1} className="min-w-0 flex-1 text-title font-semibold text-fg">
        {name}
      </Text>
      <Icon accessible={false} name="settings-outline" size={22} color={colors.fg} />
    </Pressable>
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
}: PlacesListProps & { readonly group: SpaceListGroup; readonly head: boolean }) {
  const { computer, access } = group;
  return (
    <View accessibilityLabel={group.name} testID={`places-group-${group.key}`}>
      {head && (
        <View className="flex-row items-center gap-[8px] px-[14px] pb-[4px] pt-[18px]">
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
        <View className="flex-row items-center gap-[12px] px-[14px] pb-[6px] pt-[4px]">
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
          testID={`places-access-${computer.id}`}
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
      className={`${ROW} ${kind === "worktree" ? "pl-[45px]" : ""} ${on ? "bg-fill-selected" : ""}`}
      testID={`places-row-${key}`}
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
        testID={`places-more-${computer.id}`}
        accessibilityLabel={`More for ${computer.name}`}
      >
        <View className="h-[44px] w-[44px] items-center justify-center">
          <Icon accessible={false} name="ellipsis-horizontal" size={20} color={colors.fgMuted} />
        </View>
      </ActionMenu>
    </View>
  );
}

function AddRow({
  label,
  busy = false,
  onPress,
  testID,
}: {
  readonly label: string;
  readonly busy?: boolean;
  readonly onPress: (() => void) | undefined;
  readonly testID: string;
}) {
  const disabled = busy || !onPress;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, busy }}
      disabled={disabled}
      {...(onPress && { onPress })}
      className={ROW}
      testID={testID}
    >
      <RowIcon name="add" tone={disabled ? "fgMuted" : "fg"} />
      <Name quiet={disabled}>{label}</Name>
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
      className="px-[14px] py-[6px] text-body text-fg-muted"
      testID="places-note"
    >
      {children}
    </Text>
  );
}

function Shapes() {
  return (
    <SkeletonList
      count={SHAPES.length}
      accessibilityLabel="Loading Spaces"
      renderItem={({ index }) => (
        <View className={ROW}>
          <View className="h-[22px] w-[22px] rounded-[7px] bg-fill-strong" />
          <View className="h-[14px] rounded-full bg-fill-strong" style={{ width: SHAPES[index] }} />
        </View>
      )}
    />
  );
}

function RowIcon({
  name,
  tone = "fgMuted",
}: {
  readonly name: IconName;
  readonly tone?: "fg" | "fgMuted";
}) {
  const colors = useThemeColors();
  return (
    <View className="w-[22px] items-center">
      <Icon accessible={false} name={name} size={20} color={colors[tone]} />
    </View>
  );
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

const styles = StyleSheet.create({ foot: { borderWidth: StyleSheet.hairlineWidth } });
