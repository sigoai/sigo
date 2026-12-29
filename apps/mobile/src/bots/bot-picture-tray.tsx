// The pictures and files above the message field of a Bot (BotAttachments board, decision 0237): each with its own way
// out, and one in trouble says why in its own place.
import { isImage } from "@sigo/bots/client";
import {
  attachmentSize,
  cannotSeeImages,
  cutAttachmentName,
  uploadingAttachments,
} from "@sigo/bots/contract";
import type { BotActionTarget } from "@sigo/bots/headless";
import { useBotSeesImages } from "@sigo/model-access/headless";
import { useEffect, useEffectEvent, useRef, type ReactNode } from "react";
import { Image, Pressable, ScrollView, Text, View, type ScrollViewInstance } from "react-native";

import type { TrayPicture } from "../picture-sources.ts";
import { useElevations } from "../platform/theme/elevation.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Icon, Spinner } from "../ui/index.ts";

/** Its type is what the phone says, until the computer has read its bytes. */
const isPicture = (item: TrayPicture) => isImage(item, item.picked.mediaType);

/** Space before the first tile; one in trouble comes to rest there. */
const EDGE = 14;
/** As many characters as a file has room for. */
const NAME = 20;

export interface BotPictureTrayProps {
  /** Pictures, and other files. */
  readonly items: readonly TrayPicture[];
  /** While the computer is offline they wait, and nothing about them can be tried again. */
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
  const uploading = live ? items.filter(({ state }) => state === "uploading") : [];
  const images = uploading.filter(isPicture).length;
  const note =
    (!waiting && problem) ||
    (uploading.length > 0
      ? uploadingAttachments({ images, files: uploading.length - images }, waiting)
      : problem);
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
              name={item.picked.name || `${isPicture(item) ? "Picture" : "File"} ${index + 1}`}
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
      {items.some(isPicture) && sight}
    </View>
  );
}

/** A picture is its thumbnail; a file is wider, with its name and size. */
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
  const start = useRef(0);
  const rest = useEffectEvent(() => onTrouble(start.current));
  const inTrouble = trouble !== undefined;
  useEffect(() => {
    // A file has the same width as before, so no layout tells it.
    if (inTrouble) rest();
  }, [inTrouble]);
  const busy = live && item.state === "uploading";
  const picture = isPicture(item);
  const label = busy ? `Uploading ${name}` : name;
  const { size } = item.picked;
  return (
    <View
      testID="bot-picture-tile"
      onLayout={({ nativeEvent }) => {
        start.current = nativeEvent.layout.x;
        if (trouble) onTrouble(start.current);
      }}
      className={`h-[72px] flex-row items-center rounded-[16px] ${trouble || !picture ? "w-[250px] bg-fill-regular" : "w-[72px]"}`}
    >
      {picture ? (
        <View className="size-[72px] overflow-hidden rounded-[16px] bg-surface-ground">
          <Image
            accessible
            accessibilityRole="image"
            accessibilityLabel={label}
            source={{ uri: item.picked.uri }}
            // Android would keep a photo of many megapixels in memory for this.
            resizeMethod="resize"
            className={`size-full ${busy || trouble ? "opacity-40" : ""}`}
          />
          <View
            pointerEvents="none"
            className="border-hairline absolute inset-0 rounded-[16px] border-line"
          />
          {busy && <Busy />}
        </View>
      ) : (
        <View className="w-[52px] items-center justify-center self-stretch">
          <View className={busy ? "opacity-40" : ""}>
            <Icon accessible={false} name="document-outline" size={20} color={colors.fgMuted} />
          </View>
          {busy && <Busy />}
        </View>
      )}
      {!picture && !trouble && (
        <View
          accessible
          accessibilityLabel={size === undefined ? label : `${label}, ${attachmentSize(size)}`}
          className="min-w-0 flex-1 justify-center pr-[32px]"
        >
          <Text numberOfLines={1} className="text-callout text-fg">
            {cutAttachmentName(name, NAME)}
          </Text>
          {size !== undefined && (
            <Text numberOfLines={1} className="text-label text-fg-muted">
              {attachmentSize(size)}
            </Text>
          )}
        </View>
      )}
      {trouble && (
        <View
          className={`min-w-0 flex-1 items-start justify-center pr-[32px] ${picture ? "pl-[12px]" : ""}`}
        >
          <Text
            accessibilityLabel={picture ? undefined : `${name}. ${trouble.problem}`}
            accessibilityLiveRegion="polite"
            className="text-label text-fg"
          >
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

function Busy() {
  return (
    <View pointerEvents="none" className="absolute inset-0 items-center justify-center">
      <Spinner />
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
