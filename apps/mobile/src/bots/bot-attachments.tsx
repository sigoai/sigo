// The images and files of one message (BotAttachments board, decision 0237): pictures, then files, above the words, and
// what was not added as quiet lines under them.
import {
  attachmentParts,
  attachmentSize,
  cutAttachmentName,
  missingBytesReason,
  missingPictureReason,
  pictureSize,
  skippedAttachmentLines,
  type BotAttachment,
  type BotPicture,
  type PictureSize,
  type SkippedAttachment,
  type TaskAttachment,
} from "@sigo/bots/contract";
import {
  readBotAttachmentOnce,
  useBotPicture,
  type AttachmentPlace,
  type BotActionTarget,
} from "@sigo/bots/headless";
import { useBotSeesImages } from "@sigo/model-access/headless";
import { useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { Image, Pressable, Text, View } from "react-native";
import { fromByteArray } from "react-native-quick-base64";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Icon, Spinner } from "../ui/index.ts";
import { clearAttachmentFiles, shareFile } from "./attachment-files.ts";
import { CannotSeeImages } from "./bot-picture-tray.tsx";
import { BotPictureViewer, type OpenedPicture } from "./bot-picture-viewer.tsx";

/** One picture keeps its shape within this. A tall screenshot of a phone would fill the screen otherwise. */
const ALONE: PictureSize = { width: 272, height: 340 };
/** One of several, three in a row. */
const TILE: PictureSize = { width: 94, height: 94 };
const LONGEST_NAME = 24;

type Side = "start" | "end";

interface AttachmentReach {
  readonly target: BotActionTarget;
  /** The computer answers. What this device has read before is shown without it. */
  readonly live: boolean;
  readonly botName: string;
  readonly computerName: string;
  readonly onOpen: (opened: OpenedPicture) => void;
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
  children,
}: {
  readonly target: BotActionTarget;
  readonly live: boolean;
  readonly botName: string;
  readonly computerName: string;
  readonly children: ReactNode;
}) {
  const [opened, onOpen] = useState<OpenedPicture>();
  const [sharing, onSharing] = useState<string>();
  useEffect(clearAttachmentFiles, []);
  return (
    <Reach value={{ target, live, botName, computerName, onOpen, sharing, onSharing }}>
      {children}
      {opened && (
        <BotPictureViewer
          {...opened}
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
  const { target, live, onOpen, sharing, onSharing } = useReach();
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
                  pictures: pictures.filter(({ bytes }) => bytes.state === "kept"),
                  first: picture.id,
                  own: side === "end",
                })
              }
            />
          ))}
        </View>
      )}
      {files.map((file) => (
        <FileRow
          key={file.id}
          place={place}
          file={file}
          live={live}
          sharing={sharing}
          onSharing={onSharing}
        />
      ))}
    </View>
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

/** A file is only ever handed to the system. Sigo does not open or draw it. */
function FileRow({
  place,
  file,
  live,
  sharing,
  onSharing,
  wide = false,
}: {
  readonly place: AttachmentPlace;
  readonly file: BotAttachment;
  /** Fills its place. */
  readonly wide?: boolean;
} & Pick<AttachmentReach, "live" | "sharing" | "onSharing">) {
  const queries = useQueryClient();
  const colors = useThemeColors();
  const [failed, setFailed] = useState(false);
  const saves = live && file.bytes.state === "kept";
  const busy = sharing === file.id;
  const reason = missingBytesReason(file);
  const fact = reason ?? (failed ? "Not saved. Try again." : attachmentSize(file.size));

  async function share() {
    onSharing(file.id);
    setFailed(false);
    await readBotAttachmentOnce(queries, place, file.id)
      .then((data) => shareFile(file, data))
      .catch(() => setFailed(true));
    onSharing(undefined);
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={reason ? `${file.name}. ${reason}` : `Save ${file.name}, ${fact}`}
      accessibilityState={{ disabled: !saves, busy }}
      disabled={!saves || sharing !== undefined}
      onPress={() => void share()}
      className={`min-h-[60px] ${wide ? "w-full" : "w-[292px]"} max-w-full flex-row items-center gap-3 rounded-banner bg-fill-strong px-4 py-1.5`}
    >
      <Icon accessible={false} name="document-outline" size={22} color={colors.fgMuted} />
      <View className="min-w-0 flex-1">
        <Text numberOfLines={1} className="text-callout text-fg">
          {cutAttachmentName(file.name, LONGEST_NAME)}
        </Text>
        <Text
          numberOfLines={1}
          accessibilityLiveRegion="polite"
          className="text-label text-fg-muted"
        >
          {fact}
        </Text>
      </View>
      {busy ? (
        <Spinner />
      ) : (
        saves && (
          <Icon accessible={false} name="download-outline" size={22} color={colors.fgMuted} />
        )
      )}
    </Pressable>
  );
}

/** What the agents of a Task are handed (decision 0237). A picture is a row too; it is drawn where it was sent. */
export function LocalTaskFiles({
  files,
  target,
  live,
  botId,
}: {
  readonly files: readonly TaskAttachment[];
  readonly target: BotActionTarget;
  readonly live: boolean;
  readonly botId: string;
}) {
  const [sharing, onSharing] = useState<string>();
  return (
    <View className="gap-1.5">
      {files.map(({ conversationId, attachment }) => (
        <FileRow
          key={attachment.id}
          place={{ target, botId, conversationId }}
          file={attachment}
          live={live}
          sharing={sharing}
          onSharing={onSharing}
          wide
        />
      ))}
    </View>
  );
}

/** Under the message that `lastPictureMessage` names, while the model of the Bot cannot see images. */
export function BotMessageSight({
  botId,
  onChangeModel,
}: {
  readonly botId: string;
  readonly onChangeModel: () => void;
}) {
  const { target, live, botName } = useReach();
  const sees = useBotSeesImages(target.environmentKey, target.rpc, botId, live);
  return sees === false ? (
    <CannotSeeImages place="message" botName={botName} onChangeModel={onChangeModel} />
  ) : null;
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
      <Text
        // oxlint-disable-next-line react/no-array-index-key -- the list of a message never changes, and names repeat
        key={index}
        className={`max-w-[82%] text-label text-fg-muted ${side === "end" ? "mx-4 self-end text-right" : "self-start"}`}
      >
        {`\u2068${name}\u2069 ${text}`}
      </Text>
    ),
  );
}
