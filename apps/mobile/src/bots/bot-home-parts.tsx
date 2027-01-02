// What the pages of `useBotHome` are made of.
import { useRef, type ReactNode } from "react";
import { Text, View, type ScrollViewInstance } from "react-native";

import { SheetScrollView } from "../ui/index.ts";
import { LinkedScrollContext } from "./linked-message.tsx";

/** Scrolls one page under the header. Beside a chat on an iPad it is a plain scroll view. */
export function HomeScroll({ children }: { readonly children: ReactNode }) {
  const scroll = useRef<ScrollViewInstance>(null);
  return (
    <SheetScrollView underHeader scroller={scroll} contentContainerClassName="px-[20px] pb-10 pt-3">
      <LinkedScrollContext value={scroll}>{children}</LinkedScrollContext>
    </SheetScrollView>
  );
}

/** Says why nothing changed, beside what was pressed. */
export function HomeProblem({ children }: { readonly children: string }) {
  return (
    <Text
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      testID="bot-home-problem"
      className="px-[8px] text-body text-danger"
    >
      {children}
    </Text>
  );
}

export function HomeText({ children }: { readonly children: string }) {
  return <Text className="px-[8px] text-body text-fg-muted">{children}</Text>;
}

export function HomeSection({
  label,
  aside,
  children,
}: {
  readonly label: string;
  readonly aside?: string | undefined;
  readonly children: ReactNode;
}) {
  return (
    <View accessibilityLabel={label} className="gap-2">
      <View className="flex-row px-[8px]">
        <Text accessibilityRole="header" className="flex-1 text-body font-semibold text-fg-muted">
          {label}
        </Text>
        {aside !== undefined && (
          <Text className="text-body tabular-nums text-fg-muted">{aside}</Text>
        )}
      </View>
      {children}
    </View>
  );
}
