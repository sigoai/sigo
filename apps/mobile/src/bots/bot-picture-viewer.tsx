// One picture of a message in full (IOSBotChat `pictureOpen`, decision 0237). A swipe goes to the others.
import {
  NOT_REMOVED,
  removeAttachmentQuestion,
  type BotAttachmentData,
  type BotPicture,
  type PictureSize,
} from "@sigo/bots/contract";
import { useBotPicture, useRemoveBotAttachment, type AttachmentPlace } from "@sigo/bots/headless";
import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Image, ScrollView, Text, View } from "react-native";
import type PagerView from "react-native-pager-view";
import { fromByteArray } from "react-native-quick-base64";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ScreenModal } from "../page-header/screen-modal.tsx";
import {
  Button,
  IconButton,
  Spinner,
  SwipePager,
  useConfirmDestructive,
  useSwipeTabsPager,
} from "../ui/index.ts";
import { saveToPhotos, writePicture } from "./attachment-files.ts";

export interface OpenedPicture {
  readonly place: AttachmentPlace;
  /** Those of the message whose bytes are there now. */
  readonly pictures: readonly BotPicture[];
  readonly first: string;
  /** The owner wrote the message. */
  readonly own: boolean;
}

export function BotPictureViewer({
  place,
  pictures,
  first,
  own,
  live,
  botName,
  computerName,
  onClose,
}: OpenedPicture & {
  readonly live: boolean;
  readonly botName: string;
  readonly computerName: string;
  readonly onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const pager = useRef<PagerView | null>(null);
  const [shown, setShown] = useState(first);
  const ids = pictures.map(({ id }) => id);
  const binding = useSwipeTabsPager(ids, shown, setShown, pager);
  // It was removed on another device.
  const gone = !ids.includes(shown);
  useEffect(() => {
    if (gone) onClose();
  }, [gone, onClose]);
  const picture = pictures[binding.selectedIndex];
  if (gone || !picture) return null;
  return (
    <ScreenModal screenId="bot-picture" presentation="fullScreenModal" onDismiss={onClose}>
      <View
        accessibilityViewIsModal
        testID="bot-picture-viewer"
        className="flex-1 bg-surface-canvas"
        style={{ paddingTop: insets.top, paddingBottom: Math.max(insets.bottom, 20) }}
      >
        <View className="h-[52px] flex-row items-center gap-1 pl-1.5 pr-5">
          <IconButton
            name="close"
            size={44}
            tone="strong"
            accessibilityLabel="Close"
            onPress={onClose}
          />
          <View className="min-w-0 flex-1">
            <Text
              accessibilityRole="header"
              numberOfLines={1}
              className="text-title font-semibold text-fg"
            >
              {picture.name}
            </Text>
            {pictures.length > 1 && (
              <Text className="text-label text-fg-muted">
                {`${binding.selectedIndex + 1} of ${pictures.length}`}
              </Text>
            )}
          </View>
        </View>
        <SwipePager
          values={ids}
          binding={binding}
          pagerRef={pager}
          renderPage={(id) => {
            const page = pictures.find((one) => one.id === id);
            return page && <Page place={place} picture={page} wanted={live && id === picture.id} />;
          }}
        />
        <View className="gap-1 px-5 pt-3">
          <SavePicture key={picture.id} place={place} picture={picture} live={live} />
          <RemovePicture
            key={`remove-${picture.id}`}
            place={place}
            picture={picture}
            live={live}
            question={removeAttachmentQuestion({ attachment: picture, botName, computerName, own })}
            onRemoved={onClose}
          />
        </View>
      </View>
    </ScreenModal>
  );
}

/** As large as it fits, and never larger than it is. */
function fit(picture: PictureSize, room: PictureSize): PictureSize {
  const scale = Math.min(1, room.width / picture.width, room.height / picture.height);
  return { width: picture.width * scale, height: picture.height * scale };
}

function Page({
  place,
  picture,
  wanted,
}: {
  readonly place: AttachmentPlace;
  readonly picture: BotPicture;
  readonly wanted: boolean;
}) {
  const [room, setRoom] = useState<PictureSize>();
  const preview = useBotPicture(place, picture, "preview", wanted).data;
  const original = useBotPicture(place, picture, "original", wanted);
  const size = room && fit(picture.kind, room);
  return (
    <View
      className="flex-1"
      onLayout={({ nativeEvent: { layout } }) =>
        setRoom({ width: layout.width, height: layout.height })
      }
    >
      <ScrollView
        centerContent
        maximumZoomScale={4}
        showsHorizontalScrollIndicator={false}
        showsVerticalScrollIndicator={false}
        contentContainerClassName="min-h-full items-center justify-center"
      >
        {size && (
          <View
            accessible
            accessibilityRole="image"
            accessibilityLabel={picture.name}
            className="items-center justify-center bg-fill-regular"
            style={size}
          >
            {/* It is there at once, and the original comes over it. */}
            {preview && !original.data && (
              <Image
                className="absolute inset-0"
                source={{ uri: `data:${preview.mediaType};base64,${fromByteArray(preview.data)}` }}
                style={size}
              />
            )}
            {original.data && <Original picture={picture} data={original.data} size={size} />}
            {!original.data && !original.failed && wanted && <Spinner />}
          </View>
        )}
      </ScrollView>
    </View>
  );
}

/** An original can be 20 MiB, so it is drawn from a file and not from a string. */
function Original({
  picture,
  data,
  size,
}: {
  readonly picture: BotPicture;
  readonly data: BotAttachmentData;
  readonly size: PictureSize;
}) {
  const [file] = useState(() => writePicture(picture, data));
  useEffect(() => file.remove, [file]);
  return <Image source={{ uri: file.uri }} style={size} />;
}

function SavePicture({
  place,
  picture,
  live,
}: {
  readonly place: AttachmentPlace;
  readonly picture: BotPicture;
  readonly live: boolean;
}) {
  const { data, failed, retry } = useBotPicture(place, picture, "original", live);
  const [step, setStep] = useState<"saving" | "saved" | "denied" | "failed">();
  const problem = failed
    ? "This picture did not load."
    : step === "denied"
      ? "Sigo may not add to your photos. You can allow it in the system settings."
      : step === "failed"
        ? "Not saved. Try again."
        : undefined;

  async function save(original: BotAttachmentData) {
    setStep("saving");
    const done = await saveToPhotos(picture, original).catch(() => "failed" as const);
    setStep(done);
    if (done === "saved") AccessibilityInfo.announceForAccessibility("Saved");
  }

  return (
    <View className="gap-3">
      {problem !== undefined && (
        <Text accessibilityLiveRegion="polite" className="text-center text-label text-fg-muted">
          {problem}
        </Text>
      )}
      {failed ? (
        <Button full variant="secondary" onPress={retry}>
          Try again
        </Button>
      ) : (
        <Button
          full
          variant="secondary"
          disabled={!data || step === "saved"}
          loading={step === "saving"}
          onPress={() => data && void save(data)}
        >
          {step === "saved" ? "Saved" : "Save"}
        </Button>
      )}
    </View>
  );
}

/** The system asks once, because the bytes are gone for good. */
function RemovePicture({
  place,
  picture,
  live,
  question,
  onRemoved,
}: {
  readonly place: AttachmentPlace;
  readonly picture: BotPicture;
  readonly live: boolean;
  readonly question: ReturnType<typeof removeAttachmentQuestion>;
  readonly onRemoved: () => void;
}) {
  const confirm = useConfirmDestructive();
  const { pending, failed, remove } = useRemoveBotAttachment(place, picture.id, onRemoved);
  return (
    <>
      <Button
        full
        variant="ghost"
        disabled={!live}
        loading={pending}
        onPress={() =>
          confirm({
            title: question.title,
            message: question.body,
            confirmLabel: "Remove",
            onConfirm: remove,
          })
        }
      >
        {"Remove\u2026"}
      </Button>
      {failed && (
        <Text accessibilityLiveRegion="polite" className="text-center text-label text-danger">
          {NOT_REMOVED}
        </Text>
      )}
    </>
  );
}
