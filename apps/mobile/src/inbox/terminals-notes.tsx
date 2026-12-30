// What the first page of the iPhone says beside its rows (board PhoneTerminals): that it is old, that it still waits, or
// that nothing is there.
import { Text, View } from "react-native";

import { Button, EmptyArt, SkeletonList } from "../ui/index.ts";
import { useAfter } from "../ui/patterns/chat-thread/useAfter.ts";

const SLOW_AFTER_MS = 10_000;

const SHAPES = [
  { name: 150, line: 230 },
  { name: 190, line: 170 },
  { name: 170, line: 210 },
  { name: 120, line: 190 },
] as const;

export function Note({ children }: { readonly children: string }) {
  return (
    <Text
      accessibilityLiveRegion="polite"
      className="px-[20px] pb-[6px] pt-[4px] text-body text-fg-muted"
      testID="terminals-note"
    >
      {children}
    </Text>
  );
}

function TryAgain({ onPress }: { readonly onPress: () => void }) {
  return (
    <Button variant="secondary" full testID="terminals-retry" onPress={onPress}>
      Try again
    </Button>
  );
}

/** The shape of the page after 300 ms (rule M10), and a word about it after 10 s. */
export function Loading({ onRetry }: { readonly onRetry: () => void }) {
  const slow = useAfter(SLOW_AFTER_MS, "loading");
  return (
    <View testID="terminals-loading">
      {slow && (
        <>
          <Note>Your computers have not answered yet. Sigo keeps trying.</Note>
          <View className="mx-[20px] mb-[14px] mt-[10px]">
            <TryAgain onPress={onRetry} />
          </View>
        </>
      )}
      <SkeletonList
        count={SHAPES.length}
        accessibilityLabel="Loading terminals"
        renderItem={({ index }) => (
          <View className="flex-row gap-[14px] px-[20px] py-[12px]">
            <View className="h-[26px] w-[26px] rounded-[8px] bg-fill-strong" />
            <View className="flex-1 gap-[10px] pt-[5px]">
              <View
                className="h-[14px] rounded-full bg-fill-strong"
                style={{ width: SHAPES[index]?.name }}
              />
              <View
                className="h-[12px] rounded-full bg-fill-regular"
                style={{ width: SHAPES[index]?.line }}
              />
            </View>
          </View>
        )}
      />
    </View>
  );
}

export function Blank({
  art = false,
  title,
  text,
  onRetry,
}: {
  readonly art?: boolean;
  readonly title: string;
  readonly text: string;
  readonly onRetry?: (() => void) | undefined;
}) {
  return (
    <View
      className="flex-1 items-center justify-center px-[20px] pb-[40px]"
      testID="terminals-blank"
    >
      {art && (
        <View className="mb-[-52px] mt-[-40px]">
          <EmptyArt shape="mark" size={330} />
        </View>
      )}
      <Text accessibilityRole="header" className="text-center text-title font-semibold text-fg">
        {title}
      </Text>
      <Text className="mt-[4px] text-center text-body text-fg-muted">{text}</Text>
      {onRetry && (
        <View className="mt-[20px] w-full">
          <TryAgain onPress={onRetry} />
        </View>
      )}
    </View>
  );
}
