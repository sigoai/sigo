// The images and files of one message (BotAttachments board, decision 0237): pictures, then files, above the words, and
// what was not added as quiet lines under them.
import {
  attachmentParts,
  copyLeft,
  missingPictureReason,
  pictureSize,
  removeAttachmentQuestion,
  skippedAttachmentLines,
  type BotAttachment,
  type BotConversationItem,
  type BotPicture,
  type PictureSize,
  type SkippedAttachment,
} from "@sigo/bots/contract";
import {
  useBotPicture,
  useCopiesLeft,
  type AttachmentPlace,
  type BotActionTarget,
} from "@sigo/bots/headless";
import { createContext, Fragment, useContext, useEffect, useState, type ReactNode } from "react";
import { Image, Pressable, Text, View } from "react-native";
import { fromByteArray } from "react-native-quick-base64";

import { clearAttachmentFiles } from "./attachment-files.ts";
import { FileRow } from "./bot-file-row.tsx";
import { BotPictureViewer, type OpenedPicture } from "./bot-picture-viewer.tsx";

/** The pictures of a message, as they were when one of them was opened. What became of them since is in the items. */
type Opened = Omit<OpenedPicture, "pictures"> & { readonly ids: readonly string[] };

/** One picture keeps its shape within this. A tall screenshot of a phone would fill the screen otherwise. */
const ALONE: PictureSize = { width: 272, height: 340 };
/** One of several, three in a row. */
const TILE: PictureSize = { width: 94, height: 94 };

type Side = "start" | "end";

interface AttachmentReach {
  readonly target: BotActionTarget;
  /** The computer answers. What this device has read before is shown without it. */
  readonly live: boolean;
  readonly botName: string;
  readonly computerName: string;
  readonly onOpen: (opened: Opened) => void;
  /** The system shows one share sheet at a time. */
  readonly sharing: string | undefined;
  readonly onSharing: (id: string | undefined) => void;
}

const Reach = createContext<AttachmentReach | undefined>(undefined);

function useReach(): AttachmentReach {
  const reach = useContext(Reach);
  if (!reach) throw new Error("BotAttachments needs a BotAttachmentsProvider.");
  return reach;
}

/** Where the bytes of a conversation come from. The opened picture lives here: a row of a list is reused while it scrolls. */
export function BotAttachmentsProvider({
  target,
  live,
  botName,
  computerName,
  items,
  children,
}: {
  readonly target: BotActionTarget;
  readonly live: boolean;
  readonly botName: string;
  readonly computerName: string;
  /** The messages of the conversation as they are now. */
  readonly items: readonly BotConversationItem[];
  readonly children: ReactNode;
}) {
  const [opened, onOpen] = useState<Opened>();
  const [sharing, onSharing] = useState<string>();
  useEffect(clearAttachmentFiles, []);
  return (
    <Reach value={{ target, live, botName, computerName, onOpen, sharing, onSharing }}>
      {children}
      {opened && (
        <BotPictureViewer
          {...opened}
          pictures={attachmentParts(
            items
              .flatMap((item) => ("attachments" in item && item.attachments) || [])
              .filter(({ id, bytes }) => opened.ids.includes(id) && bytes.state === "kept"),
          ).pictures.toSorted((a, b) => opened.ids.indexOf(a.id) - opened.ids.indexOf(b.id))}
          live={live}
          botName={botName}
          computerName={computerName}
          onClose={() => onOpen(undefined)}
        />
      )}
    </Reach>
  );
}

export function BotAttachments({
  attachments,
  botId,
  conversationId,
  side,
}: {
  readonly attachments: readonly BotAttachment[] | undefined;
  readonly botId: string;
  readonly conversationId: string;
  /** `end`: the owner wrote it. */
  readonly side: Side;
}) {
  if (!attachments?.length) return null;
  return (
    <AttachmentList
      attachments={attachments}
      botId={botId}
      conversationId={conversationId}
      side={side}
    />
  );
}

function AttachmentList({
  attachments,
  botId,
  conversationId,
  side,
}: {
  readonly attachments: readonly BotAttachment[];
  readonly botId: string;
  readonly conversationId: string;
  readonly side: Side;
}) {
  const { target, live, botName, computerName, onOpen, sharing, onSharing } = useReach();
  const place = { target, botId, conversationId };
  const { pictures, files } = attachmentParts(attachments);
  const [first] = pictures;
  const alone = pictures.length === 1;
  return (
    <View className={`gap-1.5 ${side === "end" ? "items-end" : "items-start"}`}>
      {first && (
        <View
          role="group"
          aria-label={alone ? "1 picture" : `${pictures.length} pictures`}
          className={`max-w-full flex-row flex-wrap gap-[5px] ${side === "end" ? "justify-end" : "justify-start"} ${alone ? "" : "w-[292px]"}`}
        >
          {pictures.map((picture) => (
            <PictureTile
              key={picture.id}
              place={place}
              picture={picture}
              size={alone ? pictureSize(first.kind, ALONE) : TILE}
              onOpen={() =>
                onOpen({
                  place,
                  ids: pictures.map(({ id }) => id),
                  first: picture.id,
                  own: side === "end",
                })
              }
            />
          ))}
        </View>
      )}
      {pictures.map(({ id }) => (
        <CopyLeft key={id} place={place} attachmentId={id} side={side} />
      ))}
      {files.map((file) => (
        <Fragment key={file.id}>
          <FileRow
            place={place}
            file={file}
            live={live}
            sharing={sharing}
            onSharing={onSharing}
            question={removeAttachmentQuestion({
              attachment: file,
              botName,
              computerName,
              own: side === "end",
            })}
          />
          <CopyLeft place={place} attachmentId={file.id} side={side} />
        </Fragment>
      ))}
    </View>
  );
}

/** On the phone that removed it: Sigo could not make sure that a CLI has no copy. */
function CopyLeft({
  place,
  attachmentId,
  side,
}: {
  readonly place: AttachmentPlace;
  readonly attachmentId: string;
  readonly side: Side;
}) {
  const text = copyLeft(useCopiesLeft(place, attachmentId));
  return text === undefined ? null : <MessageNote side={side}>{text}</MessageNote>;
}

/** One quiet line under what it is about. */
function MessageNote({ side, children }: { readonly side: Side; readonly children: string }) {
  return (
    <Text
      className={`max-w-[82%] text-label text-fg-muted ${side === "end" ? "mx-4 self-end text-right" : "self-start"}`}
    >
      {children}
    </Text>
  );
}

/** Fills the place and cuts what is too tall from the top, because a screenshot begins there. */
function cover(picture: PictureSize, place: PictureSize) {
  const scale = Math.max(place.width / picture.width, place.height / picture.height);
  const width = picture.width * scale;
  return {
    position: "absolute",
    top: 0,
    left: (place.width - width) / 2,
    width,
    height: picture.height * scale,
  } as const;
}

function PictureTile({
  place,
  picture,
  size,
  onOpen,
}: {
  readonly place: AttachmentPlace;
  readonly picture: BotPicture;
  readonly size: PictureSize;
  readonly onOpen: () => void;
}) {
  const { live, computerName } = useReach();
  const { data, failed, retry } = useBotPicture(place, picture, "preview", live);
  const look = `items-center justify-center overflow-hidden rounded-banner ${data ? "bg-surface-ground" : "bg-fill-regular"}`;
  const name = (
    <Text numberOfLines={1} className="max-w-full px-1.5 text-label font-medium text-fg">
      {picture.name}
    </Text>
  );
  const reason = missingPictureReason(picture, { name: computerName, online: live });
  if (!data && reason !== undefined)
    return (
      <View
        accessible
        accessibilityRole="image"
        accessibilityLabel={`${picture.name}. ${reason}`}
        className={look}
        style={size}
      >
        {name}
        <Text className="max-w-full px-1.5 text-center text-label text-fg-muted">{reason}</Text>
      </View>
    );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        failed ? `${picture.name}. Not loaded. Try again` : `Open ${picture.name}`
      }
      onPress={failed ? retry : onOpen}
      className={look}
      style={size}
    >
      {failed && (
        <>
          {name}
          <Text className="text-label text-fg-muted">Try again</Text>
        </>
      )}
      {data && (
        <Image
          accessible={false}
          source={{ uri: `data:${data.mediaType};base64,${fromByteArray(data.data)}` }}
          style={cover(picture.kind, size)}
        />
      )}
      <View
        pointerEvents="none"
        className="border-hairline absolute inset-0 rounded-banner border-line"
      />
    </Pressable>
  );
}

/** What came with a message and was not added, each as one quiet line. */
export function BotSkippedAttachments({
  skipped,
  botName,
  chatApp,
  side,
}: {
  readonly skipped: readonly SkippedAttachment[] | undefined;
  readonly botName: string;
  readonly chatApp?: string | undefined;
  readonly side: Side;
}) {
  const { computerName } = useReach();
  return skippedAttachmentLines(skipped, { botName, computerName, chatApp }).map(
    ({ name, text }, index) => (
      // oxlint-disable-next-line react/no-array-index-key -- the list of a message never changes, and names repeat
      <MessageNote key={index} side={side}>
        {`\u2068${name}\u2069 ${text}`}
      </MessageNote>
    ),
  );
}
