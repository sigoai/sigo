// The page of the Bots tab under its bar (IOSBotsList board, decision 0234): a list of chats in the order in which the
// Bots were made. A row has the marks of a row of Terminals.
import type { BotListStatus } from "@sigo/bots/headless";
import type { ReactNode } from "react";
import { Pressable, Text, useWindowDimensions, View } from "react-native";
import { useReducedMotion } from "react-native-reanimated";

import { BotAvatar, EmptyArt, SkeletonList, Spinner, StateMark, unreadLabel } from "../ui/index.ts";
import { ChatCapsule } from "../ui/patterns/chat-thread/ChatNote.tsx";
import { useChatLook } from "../ui/patterns/chat-thread/useChatLook.ts";
import { botRows, spentBots, type AccountBotEntry, type BotRow } from "./bot-rows.ts";

export interface SelectedBotRef {
  readonly outsideId?: string;
  readonly environmentId: string;
  readonly botId: string;
}

export interface BotsListProps {
  readonly entries: readonly AccountBotEntry[];
  readonly now: number;
  readonly status: BotListStatus;
  /** The phone itself has no connection: what the page says then, and nothing on it moves. */
  readonly stale?: string | undefined;
  /** The Bot that is open beside the list on a wide screen. */
  readonly selected?: SelectedBotRef | undefined;
  /** The keys of the rows that are being deleted. */
  readonly deleting?: ReadonlySet<string> | undefined;
  readonly onRetry: () => void;
  readonly onOpenBot: (ref: SelectedBotRef) => void;
  readonly onNewBot: () => void;
  readonly onSeePlans?: (() => void) | undefined;
}

const SHAPES = [
  { name: 96, line: 210 },
  { name: 132, line: 180 },
  { name: 118, line: 150 },
] as const;

export function BotsList({
  entries,
  now,
  status,
  stale,
  selected,
  deleting,
  onRetry,
  onOpenBot,
  onNewBot,
  onSeePlans,
}: BotsListProps) {
  if (entries.length === 0) {
    if (status === "loading") return <Loading />;
    if (status === "locked")
      return (
        <Blank
          testID="bots-locked"
          title="Open a computer to see its Bots"
          text="This phone cannot read them until then."
        />
      );
    if (status === "failed")
      return (
        <Blank
          testID="bots-failed"
          title="Could not load your Bots"
          text="Check your connection and try again."
        >
          <ChatCapsule
            label="Try again"
            tone="strong"
            testID="bots-failed-retry"
            onPress={onRetry}
          />
        </Blank>
      );
    return (
      <Blank
        art
        testID="bots-empty-state"
        title="A Bot watches something for you"
        text="New errors, pull requests or a nightly check. It does the work and tells you when it needs you."
      >
        <ChatCapsule
          label="New Bot"
          tone="primary"
          testID="bots-empty-new-button"
          onPress={onNewBot}
        />
      </Blank>
    );
  }
  return (
    <>
      {stale !== undefined && (
        <Text
          accessibilityLiveRegion="polite"
          testID="bots-stale"
          className="px-[20px] pb-[6px] pt-[4px] text-body text-fg-muted"
        >
          {stale}
        </Text>
      )}
      <CloudTime entries={entries} onSeePlans={onSeePlans} />
      {botRows(entries, now, deleting).map((row, place) => (
        <Row
          key={row.key}
          row={row}
          place={place}
          still={stale !== undefined}
          open={
            selected?.environmentId === row.entry.environmentId &&
            selected.botId === row.entry.bot.id
          }
          onPress={() =>
            onOpenBot({ environmentId: row.entry.environmentId, botId: row.entry.bot.id })
          }
        />
      ))}
    </>
  );
}

function Row({
  row: { deleting, entry, line, needs, off, runs, time },
  place,
  still,
  open,
  onPress,
}: {
  readonly row: BotRow;
  /** Its place in the list. */
  readonly place: number;
  readonly still: boolean;
  readonly open: boolean;
  readonly onPress: () => void;
}) {
  const { strong } = useChatLook();
  // From the first accessibility size of iOS on, one line holds only a few words.
  const large = useWindowDimensions().fontScale > 1.5;
  const works = runs && !still;
  const stillMarks = useReducedMotion();
  const { avatar, id, name, unread } = entry.bot;
  return (
    <Pressable
      testID={`bot-row-${id}`}
      accessibilityRole="button"
      accessibilityState={{ selected: open, disabled: deleting, busy: deleting }}
      disabled={deleting}
      accessibilityLabel={[
        name,
        needs ? "needs you" : works ? "working" : "",
        line,
        unreadLabel(unread),
        time && `${time} ago`,
      ]
        .filter(Boolean)
        .join(", ")}
      onPress={onPress}
      className={`min-h-[68px] flex-row items-center gap-[14px] py-[10px] ${open ? "mx-[8px] rounded-[16px] bg-fill-selected px-[12px]" : "px-[20px] active:bg-fill-regular"}`}
    >
      <View>
        <BotAvatar seed={avatar.seed} tone={avatar.tone} muted={off} working={works} row={place} />
        {needs && (
          <View
            accessible={false}
            testID="row-needs-you"
            className="absolute right-[-2px] top-[-2px] h-[15px] w-[15px] rounded-full border-[2px] border-surface-canvas bg-status-attention"
          />
        )}
      </View>
      <View className="min-w-0 flex-1">
        <View className="flex-row items-center gap-[8px]">
          {/* One of its conversations is not read: a weight here, and no dot (0009). */}
          <Text
            testID={`bot-row-name-${id}`}
            numberOfLines={large ? 2 : 1}
            className={`min-w-0 flex-1 text-title ${unread ? "font-bold" : strong} ${off ? "text-fg-muted" : "text-fg"}`}
          >
            {name}
          </Text>
          {deleting && <Spinner tone="neutral" />}
          {/* One thing moves in a row: its own dots. When they stand still the solid mark says it (decision 0269). */}
          {works && stillMarks && <StateMark state="working" />}
          {time !== "" && <Text className="text-body tabular-nums text-fg-muted">{time}</Text>}
        </View>
        <Text
          numberOfLines={large ? 3 : 1}
          className={`text-body ${needs || works ? "text-fg" : "text-fg-muted"}`}
        >
          {line}
        </Text>
      </View>
    </Pressable>
  );
}

/** One message for the page; each Bot that is affected says so in its row. */
function CloudTime({ entries, onSeePlans }: Pick<BotsListProps, "entries" | "onSeePlans">) {
  const { strong } = useChatLook();
  const spent = spentBots(entries);
  if (!spent) return null;
  return (
    <View
      testID="bots-cloud-time"
      className="mx-[16px] mb-[8px] mt-[4px] gap-[4px] rounded-[28px] bg-surface-card-plain px-[18px] pb-[18px] pt-[16px]"
    >
      <Text accessibilityRole="header" className={`text-title text-fg ${strong}`}>
        {"Today\u2019s cloud time is used up"}
      </Text>
      <Text className="text-body text-fg-muted">
        {onSeePlans ? `${spent.text} ${spent.more}` : spent.text}
      </Text>
      {onSeePlans && (
        <View className="mt-[12px]">
          <ChatCapsule label="See plans" tone="strong" onPress={onSeePlans} />
        </View>
      )}
    </View>
  );
}

function Loading() {
  return (
    <SkeletonList
      count={SHAPES.length}
      accessibilityLabel="Loading Bots"
      testID="bots-loading"
      renderItem={({ index }) => (
        <View className="h-[68px] flex-row items-center gap-[14px] px-[20px]">
          <View className="h-[44px] w-[44px] rounded-full bg-fill-strong" />
          <View className="gap-[10px]">
            <View
              className="h-[14px] rounded-full bg-fill-strong"
              style={{ width: SHAPES[index]?.name }}
            />
            <View
              className="h-[12px] rounded-full bg-fill-strong"
              style={{ width: SHAPES[index]?.line }}
            />
          </View>
        </View>
      )}
    />
  );
}

function Blank({
  art = false,
  title,
  text,
  testID,
  children,
}: {
  readonly art?: boolean;
  readonly title: string;
  readonly text: string;
  readonly testID: string;
  readonly children?: ReactNode;
}) {
  const { strong } = useChatLook();
  return (
    <View testID={testID} className="flex-1 items-center justify-center px-[20px] pb-[20px]">
      {art && (
        <View className="mb-[-52px] mt-[-40px]">
          <EmptyArt shape="mark" size={330} />
        </View>
      )}
      <Text accessibilityRole="header" className={`text-center text-title text-fg ${strong}`}>
        {title}
      </Text>
      <Text className="mt-[4px] text-center text-body text-fg-muted">{text}</Text>
      {children && <View className="mt-[18px]">{children}</View>}
    </View>
  );
}

/** What has just happened to a Bot. It lies over the end of the list, above the tabs, and goes by itself. */
export function BotsNotice({ text, bottom }: { readonly text: string; readonly bottom: number }) {
  const { strong } = useChatLook();
  return (
    <View pointerEvents="none" style={{ bottom }} className="absolute inset-x-[20px] items-center">
      <Text
        testID="bots-notice"
        accessibilityLiveRegion="polite"
        numberOfLines={2}
        className={`overflow-hidden rounded-[22px] border-[0.5px] border-line-hair bg-surface-card px-[20px] py-[12px] text-center text-body text-fg ${strong}`}
      >
        {text}
      </Text>
    </View>
  );
}
