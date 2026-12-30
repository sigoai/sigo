import { Text, View } from "react-native";

import { PageScroll } from "../page-header/page-scroll.tsx";
import { PageStack } from "../page-header/page-stack.tsx";
import { usePageScrolled } from "../page-header/use-page-scrolled.ts";
import { useMobilePlatform } from "../platform/theme/themeState.ts";
import { EmptyArt, TitleSwitcher } from "../ui/index.ts";

/** Holds the place of Tasks (board IOSTasks, decision 0234): the phone cannot read them yet, and says where they are. */
export function TasksScreen({ onSearch }: { readonly onSearch?: (() => void) | undefined }) {
  const android = useMobilePlatform() === "android";
  const { scrolled, scrollProps } = usePageScrolled();
  return (
    <PageStack
      header={{
        title: android ? "Tasks" : "",
        leadingView: <TitleSwitcher title="Tasks" testID="tasks-title" />,
        ...(onSearch && {
          right: [
            {
              kind: "button",
              icon: "search",
              accessibilityLabel: "Search",
              testID: "tasks-search",
              onPress: onSearch,
            },
          ],
        }),
        scrolled,
      }}
    >
      <PageScroll {...scrollProps} testID="tasks-screen">
        <View className="flex-1 items-center justify-center px-[20px] pb-[20px]">
          <EmptyArt shape="tasks" size={184} />
          <Text accessibilityRole="header" className="text-center text-title font-semibold text-fg">
            Tasks are not here yet
          </Text>
          <Text className="mt-[4px] text-center text-body text-fg-muted">
            Open them in Sigo on your computer.
          </Text>
        </View>
      </PageScroll>
    </PageStack>
  );
}
