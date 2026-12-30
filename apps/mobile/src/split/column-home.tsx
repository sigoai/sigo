// The column of the list on a wide screen (boards IPadSplit and DuoOpen, decision 0235): the pages of the phone, with
// the tabs and Search at its foot. The tab bar of the system would stand at the top of an iPad, over both columns.
import { useState, type ReactNode } from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import type { ImageSourcePropType } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { SearchView, type SearchPageProps } from "../search/search-page.tsx";
import { GlassBackdrop, Icon, type HomeTabKey } from "../ui/index.ts";
import { ShellKeyboardAvoidingView } from "../ui/infra/keyboard/ShellKeyboardAvoidingView.tsx";
import { ListFootContext } from "./list-foot.ts";

export type ColumnTabKey = Exclude<HomeTabKey, "search">;

export interface ColumnTab {
  readonly key: ColumnTabKey;
  readonly label: string;
  readonly image: { readonly default: ImageSourcePropType; readonly selected: ImageSourcePropType };
  readonly count: number;
}

const BAR = 62;
const AROUND = 21;

export function ColumnHome({
  tabs,
  tab,
  onTab,
  pages,
  search,
}: {
  readonly tabs: readonly ColumnTab[];
  readonly tab: HomeTabKey;
  readonly onTab: (tab: HomeTabKey) => void;
  readonly pages: Readonly<Record<ColumnTabKey, ReactNode>>;
  readonly search: SearchPageProps;
}) {
  const { bottom } = useSafeAreaInsets();
  const [last, setLast] = useState<ColumnTabKey>("inbox");
  if (tab !== "search" && tab !== last) setLast(tab);
  return (
    <ListFootContext value={BAR + AROUND}>
      {/* Terminals stays mounted: it reads the computers, and Search and the other pages use what it read. */}
      {tabs.map(({ key }) => (
        <View key={key} style={key === tab ? styles.fill : styles.hidden}>
          {(key === "inbox" || key === tab) && pages[key]}
        </View>
      ))}
      {tab === "search" ? (
        // Only Search moves for a keyboard. The tabs stay under it, as the ones of the system do.
        <ShellKeyboardAvoidingView style={styles.fill}>
          <SearchView {...search} onClose={() => onTab(last)} />
        </ShellKeyboardAvoidingView>
      ) : (
        <View
          pointerEvents="box-none"
          className="absolute inset-x-0 bottom-0 flex-row justify-center gap-[10px]"
          style={{ paddingBottom: Math.max(bottom, AROUND) }}
        >
          <View
            accessibilityRole="tablist"
            className="h-[62px] flex-row overflow-hidden rounded-full p-[3px]"
          >
            <GlassBackdrop shape="capsule" />
            {tabs.map((item) => (
              <Tab
                key={item.key}
                item={item}
                on={item.key === tab}
                onPress={() => onTab(item.key)}
              />
            ))}
          </View>
          <Search onPress={() => onTab("search")} />
        </View>
      )}
    </ListFootContext>
  );
}

function Tab({
  item: { key, label, image, count },
  on,
  onPress,
}: {
  readonly item: ColumnTab;
  readonly on: boolean;
  readonly onPress: () => void;
}) {
  const colors = useThemeColors();
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityState={{ selected: on }}
      accessibilityLabel={count > 0 ? `${label}, ${count} need you` : label}
      onPress={onPress}
      className={`w-[80px] items-center justify-center gap-[2px] rounded-full active:opacity-70 ${on ? "bg-fill-selected" : ""}`}
      testID={`tab-${key}`}
    >
      <View>
        <Image
          source={on ? image.selected : image.default}
          style={styles.icon}
          tintColor={colors.fg}
        />
        {count > 0 && (
          <View className="absolute left-[19px] top-[-6px] h-[20px] min-w-[20px] items-center justify-center rounded-full bg-fill-badge px-[6px]">
            <Text allowFontScaling={false} className="text-label font-medium text-fg-on-danger">
              {count > 99 ? "99+" : count}
            </Text>
          </View>
        )}
      </View>
      {/* The bar keeps its height at every text size, as the system bar does. */}
      <Text allowFontScaling={false} className="text-caption font-semibold text-fg">
        {label}
      </Text>
    </Pressable>
  );
}

function Search({ onPress }: { readonly onPress: () => void }) {
  const colors = useThemeColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Search"
      onPress={onPress}
      className="h-[62px] w-[62px] items-center justify-center overflow-hidden rounded-full active:opacity-70"
      testID="tab-search"
    >
      <GlassBackdrop shape="circle" />
      <Icon accessible={false} name="search" size={26} color={colors.fg} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  hidden: { display: "none" },
  icon: { width: 27, height: 27 },
});
