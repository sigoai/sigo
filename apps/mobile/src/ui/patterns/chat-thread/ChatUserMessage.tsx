import { mentionParts, sentImages } from "@sigo/conversations/headless";
import { useEffect, useEffectEvent, useState } from "react";
import { Image, ScrollView, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";

export type ReadSentImage = (path: string, signal: AbortSignal) => Promise<string | null>;

function SentImage({
  path,
  label,
  readImage,
}: {
  readonly path?: string | undefined;
  readonly label: string;
  readonly readImage?: ReadSentImage | undefined;
}) {
  const [loaded, setLoaded] = useState<string | null>(null);
  const read = useEffectEvent((file: string, signal: AbortSignal) => readImage?.(file, signal));
  const canRead = Boolean(readImage);
  const colors = useThemeColors();
  useEffect(() => {
    if (!canRead || !path) return;
    const controller = new AbortController();
    void read(path, controller.signal)?.then(
      (uri) => {
        if (!controller.signal.aborted) setLoaded(uri);
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [canRead, path]);

  return (
    <View
      accessibilityRole="image"
      accessibilityLabel={label}
      className="h-[64px] w-[64px] items-center justify-center overflow-hidden rounded-xl bg-fill-strong"
    >
      {canRead && loaded ? (
        <Image source={{ uri: loaded }} className="h-full w-full" onError={() => setLoaded(null)} />
      ) : (
        <Icon name="image-outline" size={20} color={colors.fgMuted} />
      )}
    </View>
  );
}

export function ChatUserMessage({
  text,
  readImage,
}: {
  readonly text: string;
  readonly readImage?: ReadSentImage | undefined;
}) {
  const parsed = sentImages(text);
  const bridgeImages = /^(?:\[Image [1-9][0-9]*\](?:\s+|$))+/u.exec(parsed.text)?.[0] ?? "";
  const bridgeLabels = bridgeImages.match(/Image \d+/gu) ?? [];
  const body = parsed.text.slice(bridgeImages.length);
  return (
    <View className="max-w-[80%] gap-[6px] self-end">
      {(parsed.images.length > 0 || bridgeLabels.length > 0) && (
        <ScrollView
          horizontal
          className="h-[64px] grow-0 self-end"
          contentContainerClassName="justify-end gap-[8px]"
          showsHorizontalScrollIndicator={false}
        >
          {parsed.images.map((path, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- Attachment order is fixed by the sent message.
            <SentImage key={index} path={path} label={`Image ${index + 1}`} readImage={readImage} />
          ))}
          {bridgeLabels.map((label) => (
            <SentImage key={label} path={`[${label}]`} label={label} readImage={readImage} />
          ))}
        </ScrollView>
      )}
      {body !== "" && (
        <View className="self-end rounded-[18px] bg-surface-card-plain px-[14px] py-[9px]">
          <Text selectable className="text-callout leading-[22px] text-fg">
            {mentionParts(body).map((part, index) =>
              typeof part === "string" ? (
                part
              ) : (
                <Text
                  // oxlint-disable-next-line react/no-array-index-key -- Reference order is fixed by the sent message.
                  key={index}
                  className="rounded-sm bg-fill-strong font-mono text-keycap text-fg"
                >
                  {part.mention.split("/").at(-1) ?? part.mention}
                </Text>
              ),
            )}
          </Text>
        </View>
      )}
    </View>
  );
}
