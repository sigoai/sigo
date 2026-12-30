import { useState } from "react";
import { Pressable, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { PageStack } from "../page-header/page-stack.tsx";
import { textSelectionColors } from "../platform/theme/palette.ts";
import { useMobilePlatform } from "../platform/theme/themeState.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { rememberOpened } from "../storage/preferences-storage.ts";
import { GlassBackdrop, Icon, type IconName } from "../ui/index.ts";
import type { SearchItem } from "./search-items.ts";
import { SearchList, type SearchListProps } from "./search-list.tsx";

export type SearchPageProps = Pick<SearchListProps, "items" | "away" | "onStart">;

function open(item: SearchItem): void {
  rememberOpened(item.key);
  item.open();
}

/** The round button beside the tabs of the iPhone: the system brings the field and the keyboard. */
export function SearchPage(props: SearchPageProps) {
  const [query, setQuery] = useState("");
  const { top, bottom } = useSafeAreaInsets();
  return (
    <PageStack
      header={{
        title: "",
        search: {
          placeholder: "Search",
          onChangeText: setQuery,
          onCancel: () => setQuery(""),
          hideWhenScrolling: false,
          inTabBar: true,
        },
      }}
    >
      <SearchList
        {...props}
        query={query}
        onOpen={open}
        end={bottom}
        // The field is in the tab bar, so nothing of the system keeps the list off the top.
        scrollProps={{ contentInsetAdjustmentBehavior: "never", style: { paddingTop: top } }}
      />
    </PageStack>
  );
}

/** Search with a field of its own: the whole screen on Android, the column of the list on a wide screen. */
export function SearchView({
  onClose,
  ...props
}: SearchPageProps & { readonly onClose: () => void }) {
  const [query, setQuery] = useState("");
  const android = useMobilePlatform() === "android";
  const { top, bottom } = useSafeAreaInsets();
  const list = (
    <SearchList
      {...props}
      query={query}
      onOpen={(item) => {
        onClose();
        open(item);
      }}
      onStart={(words) => {
        onClose();
        props.onStart(words);
      }}
    />
  );
  if (android)
    return (
      <View className="flex-1 bg-surface-canvas" style={{ paddingTop: top }} testID="search-view">
        <View className="h-[64px] flex-row items-center border-b border-line-hair px-[4px]">
          <Plain label="Close search" icon="arrow-back" size={24} onPress={onClose} />
          <Field query={query} onQuery={setQuery} />
          {query !== "" && (
            <Plain label="Clear" icon="close" size={22} onPress={() => setQuery("")} />
          )}
        </View>
        {list}
      </View>
    );
  return (
    <View className="flex-1 bg-surface-canvas" style={{ paddingTop: top + 8 }} testID="search-view">
      {list}
      <View
        className="flex-row items-center gap-[10px] px-[16px] pt-[10px]"
        style={{ paddingBottom: Math.max(bottom, 21) }}
      >
        <View className="h-[50px] flex-1 flex-row items-center overflow-hidden rounded-full pl-[16px]">
          <GlassBackdrop shape="capsule" />
          <SearchGlyph />
          <Field query={query} onQuery={setQuery} />
          {query !== "" && (
            <Plain label="Clear" icon="close" size={18} onPress={() => setQuery("")} />
          )}
        </View>
        <View className="h-[50px] w-[50px] items-center justify-center overflow-hidden rounded-full">
          <GlassBackdrop shape="capsule" />
          <Plain label="Close search" icon="close" size={20} onPress={onClose} />
        </View>
      </View>
    </View>
  );
}

function SearchGlyph() {
  const colors = useThemeColors();
  return <Icon accessible={false} name="search" size={20} color={colors.fgMuted} />;
}

function Field({
  query,
  onQuery,
}: {
  readonly query: string;
  readonly onQuery: (text: string) => void;
}) {
  const colors = useThemeColors();
  const platform = useMobilePlatform();
  return (
    <TextInput
      autoFocus
      accessibilityLabel="Search"
      placeholder="Search"
      placeholderTextColor={colors.fgMuted}
      {...textSelectionColors(colors, platform)}
      value={query}
      onChangeText={onQuery}
      autoCapitalize="none"
      autoCorrect={false}
      returnKeyType="search"
      disableFullscreenUI
      className="h-[48px] min-w-0 flex-1 px-[8px] py-0 text-title-lg font-normal text-fg"
      testID="search-field"
    />
  );
}

function Plain({
  label,
  icon,
  size,
  onPress,
}: {
  readonly label: string;
  readonly icon: IconName;
  readonly size: number;
  readonly onPress: () => void;
}) {
  const colors = useThemeColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      className="h-[48px] w-[48px] items-center justify-center active:opacity-60"
    >
      <Icon accessible={false} name={icon} size={size} color={colors.fg} />
    </Pressable>
  );
}
