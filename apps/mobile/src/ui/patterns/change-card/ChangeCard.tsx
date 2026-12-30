// One changed file on the page of what an agent changed (IOSChanges): its name, how much, and its lines under it. The
// lines come in pieces, each a row of the page's list, so a long file does not have to be drawn whole.
import { Pressable, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { READING_COLUMN } from "../../foundation/readingColumn.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { SkeletonBlocks } from "../../primitives/skeleton/Skeleton.tsx";
import { SKELETON_AFTER_MS, useAfter } from "../chat-thread/useAfter.ts";
import { useChatLook } from "../chat-thread/useChatLook.ts";

export interface ChangeLine {
  readonly key: string;
  /** `gap`: lines between this one and the next did not change. */
  readonly kind: "add" | "remove" | "same" | "gap";
  /** Its number in the file as it is now; a removed line has none. */
  readonly number: number | null;
  readonly text: string;
}

const CORNERS = {
  ios: { top: "rounded-t-[26px]", bottom: "rounded-b-[26px]" },
  android: { top: "rounded-t-[24px]", bottom: "rounded-b-[24px]" },
} as const;

function useCorners() {
  return CORNERS[useChatLook().radius === "rounded-[26px]" ? "ios" : "android"];
}

function countWords(added: number | null, removed: number | null): string {
  return `${added ?? 0} ${added === 1 ? "line" : "lines"} added, ${removed ?? 0} removed`;
}

/** How many lines were added and removed. A count that Git does not give is left out. */
export function ChangeCounts({
  added,
  removed,
  large = false,
}: {
  readonly added: number | null;
  readonly removed: number | null;
  /** Beside the title of the page. */
  readonly large?: boolean;
}) {
  const size = large ? "text-title" : "text-body";
  return (
    <Text
      className={`shrink-0 tabular-nums ${size}`}
      accessibilityLabel={countWords(added, removed)}
    >
      {added !== null && <Text className={`text-fg-diff-added ${size}`}>+{added}</Text>}
      {added !== null && removed !== null && " "}
      {removed !== null && <Text className={`text-fg-diff-removed ${size}`}>−{removed}</Text>}
    </Text>
  );
}

export function ChangeHead({
  name,
  folder,
  added,
  removed,
  kind,
  open,
  onToggle,
  testID,
}: {
  readonly name: string;
  readonly folder: string;
  readonly added: number | null;
  readonly removed: number | null;
  /** What it is, for a file without lines: `Picture`. */
  readonly kind?: string | undefined;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly testID?: string | undefined;
}) {
  const colors = useThemeColors();
  const { strong } = useChatLook();
  const corners = useCorners();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={[name, folder, kind ?? countWords(added, removed)]
        .filter(Boolean)
        .join(", ")}
      accessibilityState={{ expanded: open }}
      onPress={onToggle}
      className={`min-h-[66px] flex-row items-center gap-[12px] bg-surface-card py-[10px] pl-[18px] pr-[16px] active:opacity-70 ${corners.top} ${open ? "" : corners.bottom}`}
    >
      <View className="min-w-0 flex-1">
        <Text className={`text-title text-fg ${strong}`}>{name}</Text>
        {folder !== "" && (
          <Text numberOfLines={1} className="text-body text-fg-muted">
            {folder}
          </Text>
        )}
      </View>
      {kind ? (
        <Text className="text-body text-fg-muted">{kind}</Text>
      ) : (
        <ChangeCounts added={added} removed={removed} />
      )}
      <Icon name={open ? "chevron-down" : "chevron-forward"} size={12} color={colors.fgSubtle} />
    </Pressable>
  );
}

const ROWS = {
  add: { ground: "bg-fill-diff-added", sign: "+", said: "Added" },
  remove: { ground: "bg-fill-diff-removed", sign: "−", said: "Removed" },
  same: { ground: "", sign: "", said: "Same" },
} as const;
const MONO = "font-mono text-[13px] leading-[21px]";

/** A piece of the lines of a file; `last` ends the card. Long lines wrap: nothing a person judges is cut off. */
export function ChangeLines({
  lines,
  digits,
  last,
}: {
  readonly lines: readonly ChangeLine[];
  /** How many digits the longest number of the file has. */
  readonly digits: number;
  readonly last: boolean;
}) {
  const corners = useCorners();
  return (
    <View className={`bg-surface-card ${last ? `pb-[14px] ${corners.bottom}` : ""}`}>
      {lines.map(({ key, kind, number, text }) => {
        if (kind === "gap") return <View key={key} className="h-[14px]" />;
        const { ground, sign, said } = ROWS[kind];
        return (
          <View
            key={key}
            accessible
            accessibilityLabel={`${said}${number === null ? "" : `, line ${number}`}: ${text}`}
            className={`flex-row gap-[6px] pl-[6px] pr-[14px] ${ground}`}
          >
            <Text
              className={`text-right text-fg-muted ${MONO}`}
              style={{ width: Math.max(3, digits) * 8 }}
            >
              {number ?? ""}
            </Text>
            <Text
              className={`w-[10px] ${kind === "add" ? "text-fg-diff-added" : "text-fg-diff-removed"} ${MONO}`}
            >
              {sign}
            </Text>
            <Text className={`min-w-0 flex-1 text-fg ${MONO}`}>{text}</Text>
          </View>
        );
      })}
    </View>
  );
}

/** Why the lines of an open file are not there; without words, they are on their way. */
export function ChangeText({ text }: { readonly text?: string | undefined }) {
  const corners = useCorners();
  return (
    <View className={`bg-surface-card px-[18px] pb-[18px] pt-[2px] ${corners.bottom}`}>
      {text === undefined ? (
        <View
          accessibilityLabel="Loading the lines"
          className="h-[63px] rounded-[8px] bg-fill-faint"
        />
      ) : (
        <Text className="text-callout text-fg-muted">{text}</Text>
      )}
    </View>
  );
}

/** Where the title and the cards will be. */
export function ChangeBones() {
  const { radius } = useChatLook();
  const visible = useAfter(SKELETON_AFTER_MS, "loading");
  return (
    <View
      testID="changes-loading"
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel="Loading the changes"
      accessibilityState={{ busy: true }}
    >
      {visible && (
        <SkeletonBlocks className={`${READING_COLUMN} gap-[10px] px-[16px] pt-[12px]`}>
          <View className="m-[4px] h-[26px] w-[58%] rounded-[8px] bg-fill-regular" />
          <View className={`h-[260px] bg-surface-card ${radius}`} />
          <View className={`h-[200px] bg-surface-card ${radius}`} />
        </SkeletonBlocks>
      )}
    </View>
  );
}
