import { useStore } from "@sigo/state/react";
import type { ReactNode } from "react";
import {
  Platform,
  Pressable,
  ScrollView,
  Text,
  useWindowDimensions,
  View,
  type ScrollViewProps,
} from "react-native";

import { ExplainerItems } from "../explainers/explainer-search.tsx";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { recentlyOpenedStore } from "../storage/preferences-storage.ts";
import { AgentMark, BotAvatar, Button, Icon, SpaceMark, StateMark } from "../ui/index.ts";
import {
  awayNote,
  matchAt,
  searchHits,
  type SearchHit,
  type SearchItem,
  type SearchMark,
} from "./search-items.ts";

// What Search shows under or over its field (board IOSSearch): one line for each thing, whatever its kind.

const ROW = Platform.OS === "android" ? "min-h-[48px]" : "min-h-[46px]";

export interface SearchListProps {
  readonly items: readonly SearchItem[];
  /** The names of the computers that could not be asked. */
  readonly away: readonly string[];
  readonly query: string;
  readonly onOpen: (item: SearchItem) => void;
  /** Starts an agent with the words that found nothing. */
  readonly onStart: (words: string) => void;
  /** What the system lays over the end of the list. */
  readonly end?: number;
  readonly scrollProps?: ScrollViewProps | undefined;
}

export function SearchList({ items, query, end = 0, scrollProps, ...rest }: SearchListProps) {
  const asked = query.trim();
  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      {...scrollProps}
      contentContainerStyle={{ flexGrow: 1, paddingBottom: 24 + end }}
      accessibilityLabel="Search results"
      testID="search-results"
    >
      <ExplainerItems query={asked}>
        {(explainers) => <Found {...rest} asked={asked} items={items} explainers={explainers} />}
      </ExplainerItems>
    </ScrollView>
  );
}

function Found({
  items,
  explainers,
  away,
  asked,
  onOpen,
  onStart,
}: Pick<SearchListProps, "items" | "away" | "onOpen" | "onStart"> & {
  /** The page of all of them, and those that have the words in them. */
  readonly explainers: readonly SearchItem[];
  readonly asked: string;
}) {
  const recent = useStore(recentlyOpenedStore, (keys) => keys);
  const [all, ...matching] = explainers;
  const known = all ? [...items, all] : items;
  const opened = recent.flatMap((key) => known.find((item) => item.key === key) ?? []);
  const hits: readonly SearchHit[] = asked
    ? [
        ...searchHits(known, asked),
        ...matching.map((item) => ({ item, at: matchAt(item.name, asked) })),
      ]
    : [...opened, ...(all && !opened.includes(all) ? [all] : [])].map((item) => ({ item, at: -1 }));
  const foot = asked && hits.length > 0 ? awayNote(away) : undefined;
  return (
    <>
      {!asked && opened.length > 0 && (
        <Text
          accessibilityRole="header"
          className="px-[20px] pb-[4px] pt-[6px] text-body text-fg-muted"
        >
          Recent
        </Text>
      )}
      {hits.map((hit) => (
        <Row key={hit.item.key} hit={hit} length={asked.length} onPress={() => onOpen(hit.item)} />
      ))}
      {foot !== undefined && (
        <Text
          accessibilityLiveRegion="polite"
          className="px-[20px] pt-[10px] text-body text-fg-muted"
        >
          {foot}
        </Text>
      )}
      {asked !== "" && hits.length === 0 && (
        <View className="flex-1 justify-end gap-[2px] px-[20px] pt-[24px]" testID="search-none">
          <Text accessibilityRole="header" className="text-title font-semibold text-fg">
            Nothing found
          </Text>
          <Text className="text-body text-fg-muted">
            {`Nothing has \u201c${asked}\u201d in its name.`}
          </Text>
          <View className="mt-[14px]">
            <Button variant="primary" full onPress={() => onStart(asked)} testID="search-start">
              Start an agent with this
            </Button>
          </View>
        </View>
      )}
    </>
  );
}

function Mark({ mark, off }: { readonly mark: SearchMark; readonly off: boolean }): ReactNode {
  const colors = useThemeColors();
  switch (mark.kind) {
    case "agent":
      return <AgentMark agent={mark.agent} quiet={off} size={24} />;
    case "space":
      return <SpaceMark index={mark.index} quiet={off} size={22} />;
    case "bot":
      return <BotAvatar seed={mark.seed} tone={mark.tone} muted={off} size="sm" />;
    case "explainer":
      return <Icon accessible={false} name="reader-outline" size={22} color={colors.fgMuted} />;
    case "setting":
      return <Icon accessible={false} name="settings-outline" size={22} color={colors.fgMuted} />;
  }
}

const SAID = { needs: "needs you", working: "working" } as const;

function Row({
  hit: { item, at },
  length,
  onPress,
}: {
  readonly hit: SearchHit;
  readonly length: number;
  readonly onPress: () => void;
}) {
  const { name, where, mark, state, off } = item;
  // From the first accessibility size of iOS on, one line has no room for a name and its place.
  const large = useWindowDimensions().fontScale > 1.5;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[
        name,
        mark.kind === "space" && "Space",
        where,
        state ? SAID[state] : off && "offline",
      ]
        .filter(Boolean)
        .join(", ")}
      onPress={onPress}
      className={`${ROW} flex-row items-center gap-[10px] px-[20px] py-[6px] active:bg-fill-regular`}
      testID={`search-row-${item.key}`}
    >
      <View className="h-[26px] w-[26px] items-center justify-center">
        <Mark mark={mark} off={off} />
      </View>
      <View
        className={`ml-[4px] min-w-0 flex-1 ${large ? "" : "flex-row items-center gap-[10px]"}`}
      >
        <Text
          numberOfLines={1}
          className={`shrink text-title font-normal ${off ? "text-fg-muted" : "text-fg"}`}
        >
          {at < 0 ? (
            name
          ) : (
            <>
              {name.slice(0, at)}
              <Text className="font-bold">{name.slice(at, at + length)}</Text>
              {name.slice(at + length)}
            </>
          )}
        </Text>
        <Text numberOfLines={1} className={`text-body text-fg-muted ${large ? "" : "max-w-[45%]"}`}>
          {where}
        </Text>
      </View>
      {state && <StateMark state={state} />}
    </Pressable>
  );
}
