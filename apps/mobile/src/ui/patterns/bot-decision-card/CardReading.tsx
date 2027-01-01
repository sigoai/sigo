// What has to be read whole before it is approved or started: it scrolls between the title of the card and its buttons,
// and says how much is left (rule A8).
import { formatLinesBelow, type TextReading } from "@sigo/bots/headless";
import { useRef, type ReactNode } from "react";
import { ScrollView, View, type ScrollViewInstance } from "react-native";

import { CardSmallButton } from "../review-card/cardParts.tsx";

const LINE_HEIGHT = 21;

/** Give it another `key` for another text: it starts at the first line. */
export function CardReading({
  reading: { read, linesBelow, report },
  children,
}: {
  readonly reading: TextReading;
  readonly children: ReactNode;
}) {
  const scroller = useRef<ScrollViewInstance>(null);
  // The events tell one size each, and what is drawn does not depend on them.
  const size = useRef({ height: 0, contentHeight: 0, offset: 0 });

  function look(change: Partial<typeof size.current>) {
    size.current = { ...size.current, ...change };
    report({ ...size.current, lineHeight: LINE_HEIGHT });
  }

  return (
    <View className="mt-2.5">
      <ScrollView
        ref={scroller}
        testID="card-reading"
        nestedScrollEnabled
        alwaysBounceVertical={false}
        persistentScrollbar
        scrollEventThrottle={32}
        onLayout={({ nativeEvent }) => look({ height: nativeEvent.layout.height })}
        onContentSizeChange={(_, contentHeight) => look({ contentHeight })}
        onScroll={({ nativeEvent }) => look({ offset: nativeEvent.contentOffset.y })}
        className="max-h-[260px] grow-0"
      >
        {children}
      </ScrollView>
      {!read && linesBelow > 0 && (
        <CardSmallButton
          testID="card-read-on"
          label={`${formatLinesBelow(linesBelow)}. Go to the end`}
          onPress={() => scroller.current?.scrollToEnd({ animated: false })}
        >
          {`${formatLinesBelow(linesBelow)} \u2193`}
        </CardSmallButton>
      )}
    </View>
  );
}
