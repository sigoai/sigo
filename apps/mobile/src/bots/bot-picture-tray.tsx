// The pictures above the message field of a Bot (BotAttachments board, decision 0237): each with its own way out, and
// one in trouble says why in its own place.
import { cannotSeeImages, uploadingImages } from "@sigo/bots/contract";
import type { BotActionTarget } from "@sigo/bots/headless";
import { useBotSeesImages } from "@sigo/model-access/headless";
import { useRef, type ReactNode } from "react";
import { Image, Pressable, ScrollView, Text, View, type ScrollViewInstance } from "react-native";

import type { TrayPicture } from "../picture-tray.ts";
import { useElevations } from "../platform/theme/elevation.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Icon, Spinner } from "../ui/index.ts";

/** Space before the first tile; one in trouble comes to rest there. */
const EDGE = 14;

export interface BotPictureTrayProps {
  readonly items: readonly TrayPicture[];
  /** While the computer is offline the pictures wait, and nothing about them can be tried again. */
  readonly live: boolean;
  /** Send was pressed, and the message waits for its pictures. */
  readonly waiting: boolean;
  /** What is true of all of them, such as that there are too many. */
  readonly problem: string;
  /** That the model cannot see them. */
  readonly sight?: ReactNode;
  readonly onRemove: (id: string) => void;
  readonly onRetry: (id: string) => void;
}

export function BotPictureTray({
  items,
  live,
  waiting,
  problem,
  sight,
  onRemove,
  onRetry,
}: BotPictureTrayProps) {
  const row = useRef<ScrollViewInstance>(null);
  const uploading = live ? items.filter(({ state }) => state === "uploading").length : 0;
  const note =
    (!waiting && problem) || (uploading > 0 ? uploadingImages(uploading, waiting) : problem);
  if (items.length === 0 && !note) return null;
  return (
    <View testID="bot-picture-tray">
      {items.length > 0 && (
        <ScrollView
          ref={row}
          horizontal
          role="group"
          aria-label={items.length === 1 ? "1 attachment" : `${items.length} attachments`}
          className="grow-0"
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="always"
          contentContainerClassName="gap-[8px] px-[14px] pb-[2px] pt-[12px]"
        >
          {items.map((item, index) => (
            <TrayTile
              key={item.id}
              item={item}
              name={item.picked.name || `Picture ${index + 1}`}
              live={live}
              onRemove={() => onRemove(item.id)}
              onRetry={() => onRetry(item.id)}
              onTrouble={(x) => row.current?.scrollTo({ x: x - EDGE })}
            />
          ))}
        </ScrollView>
      )}
      {note !== "" && (
        <Text
          testID="bot-picture-note"
          accessibilityLiveRegion="polite"
          className={`pl-[18px] pr-[14px] text-label text-fg-muted ${items.length > 0 ? "pt-[6px]" : "pt-[12px]"}`}
        >
          {note}
        </Text>
      )}
      {items.length > 0 && sight}
    </View>
  );
}

function TrayTile({
  item,
  name,
  live,
  onRemove,
  onRetry,
  onTrouble,
}: {
  readonly item: TrayPicture;
  readonly name: string;
  readonly live: boolean;
  readonly onRemove: () => void;
  readonly onRetry: () => void;
  /** It says why it was not added, this far from the start of the row. */
  readonly onTrouble: (x: number) => void;
}) {
  const colors = useThemeColors();
  const { overlay } = useElevations();
  // It is tried again by itself when the computer is back.
  const trouble = item.state === "unsaved" && (live || !item.again) ? item : undefined;
  const busy = live && item.state === "uploading";
  return (
    <View
      testID="bot-picture-tile"
      onLayout={trouble && (({ nativeEvent }) => onTrouble(nativeEvent.layout.x))}
      className={`h-[72px] flex-row items-center rounded-[16px] ${trouble ? "w-[250px] bg-fill-regular" : "w-[72px]"}`}
    >
      <View className="size-[72px] overflow-hidden rounded-[16px] bg-surface-ground">
        <Image
          accessible
          accessibilityRole="image"
          accessibilityLabel={busy ? `Uploading ${name}` : name}
          source={{ uri: item.picked.uri }}
          // Android would keep a photo of many megapixels in memory for this.
          resizeMethod="resize"
          className={`size-full ${busy || trouble ? "opacity-40" : ""}`}
        />
        <View
          pointerEvents="none"
          className="border-hairline absolute inset-0 rounded-[16px] border-line"
        />
        {busy && (
          <View pointerEvents="none" className="absolute inset-0 items-center justify-center">
            <Spinner />
          </View>
        )}
      </View>
      {trouble && (
        <View className="min-w-0 flex-1 items-start justify-center pl-[12px] pr-[32px]">
          <Text accessibilityLiveRegion="polite" className="text-label text-fg">
            {trouble.problem}
          </Text>
          {trouble.again && (
            <QuietButton
              label="Try again"
              accessibilityLabel={`Try again with ${name}`}
              onPress={onRetry}
              className="-mb-[14px] -ml-[12px] -mt-[10px]"
            />
          )}
        </View>
      )}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Remove ${name}`}
        onPress={onRemove}
        className="absolute -right-[10px] -top-[10px] size-[44px] items-center justify-center"
      >
        <View
          className="size-[24px] items-center justify-center rounded-full bg-surface-modal"
          style={{ boxShadow: overlay }}
        >
          <Icon accessible={false} name="close" size={12} color={colors.fg} />
        </View>
      </Pressable>
    </View>
  );
}

function QuietButton({
  label,
  accessibilityLabel = label,
  onPress,
  className,
}: {
  readonly label: string;
  readonly accessibilityLabel?: string;
  readonly onPress: () => void;
  readonly className: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      className={`min-h-[44px] justify-center px-[12px] active:opacity-70 ${className}`}
    >
      <Text className="text-body font-medium text-fg">{label}</Text>
    </Pressable>
  );
}

/** Says so before anything is sent, once this phone knows it. */
export function BotSight({
  target,
  botId,
  botName,
  live,
  onChangeModel,
}: {
  readonly target: Pick<BotActionTarget, "environmentKey" | "rpc">;
  readonly botId: string;
  readonly botName: string;
  readonly live: boolean;
  readonly onChangeModel: () => void;
}) {
  const sees = useBotSeesImages(target.environmentKey, target.rpc, botId, live);
  return sees === false ? (
    <CannotSeeImages place="field" botName={botName} onChangeModel={onChangeModel} />
  ) : null;
}

/** Helper text with the way out: under a message, and above the field before one is sent. */
export function CannotSeeImages({
  place,
  botName,
  onChangeModel,
}: {
  readonly place: "message" | "field";
  readonly botName: string;
  readonly onChangeModel: () => void;
}) {
  return (
    <View
      className={`flex-row items-center gap-[2px] pr-[2px] ${place === "field" ? "pl-[18px] pt-[6px]" : "justify-end pl-[16px]"}`}
    >
      <Text accessibilityLiveRegion="polite" className="shrink text-label text-fg-muted">
        {cannotSeeImages(botName)}
      </Text>
      <QuietButton label="Change model" onPress={onChangeModel} className="-my-[6px]" />
    </View>
  );
}
