import {
  attachmentParts,
  type BotAttachment,
  type BotAttachmentData,
  type BotPicture,
} from "@sigo/bots/contract";
import {
  botMutationPolicy,
  readBotAttachmentOnce,
  useBotPicture,
  type AttachmentPlace,
} from "@sigo/bots/headless";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import {
  FileRow,
  MessagePictures,
  PictureTile,
  PictureViewer,
  type MessageSide,
} from "../../ui/index.ts";
import { downloadFile } from "../../ui/lib/download-file.ts";
import { useNear } from "../../ui/lib/use-near.ts";

/** The computer that has the bytes, and whether it answers now. */
export interface AttachmentReach {
  readonly target: AttachmentPlace["target"];
  readonly online: boolean;
}

/** Its bytes come from other people, so it is saved without a type that could open it. */
function save({ name }: BotAttachment, { data }: BotAttachmentData) {
  downloadFile(new Uint8Array(data), name, "application/octet-stream");
}

/** The pictures of a message, then its files (decision 0237). They stand above its words. */
export function MessageAttachments({
  reach,
  message: { botId, conversationId },
  attachments,
  side,
}: {
  readonly reach: AttachmentReach;
  readonly message: Pick<AttachmentPlace, "botId" | "conversationId">;
  readonly attachments: readonly BotAttachment[] | undefined;
  readonly side: MessageSide;
}) {
  const [openId, setOpenId] = useState<string>();
  const { pictures, files } = attachmentParts(attachments);
  const place = { target: reach.target, botId, conversationId };
  const position = pictures.findIndex(({ id }) => id === openId);
  const open = pictures[position];
  return (
    <>
      {pictures.length > 0 && (
        <MessagePictures count={pictures.length} side={side}>
          {pictures.map((picture) => (
            <MessagePicture
              key={picture.id}
              place={place}
              online={reach.online}
              picture={picture}
              alone={pictures.length === 1}
              onOpen={() => setOpenId(picture.id)}
            />
          ))}
        </MessagePictures>
      )}
      {files.map((file) => (
        <MessageFile key={file.id} place={place} online={reach.online} file={file} />
      ))}
      {open && (
        <OpenPicture
          place={place}
          online={reach.online}
          picture={open}
          position={position}
          count={pictures.length}
          onStep={(by) =>
            setOpenId(pictures[(position + by + pictures.length) % pictures.length]?.id)
          }
          onClose={() => setOpenId(undefined)}
        />
      )}
    </>
  );
}

function MessagePicture({
  place,
  online,
  picture,
  alone,
  onOpen,
}: {
  readonly place: AttachmentPlace;
  readonly online: boolean;
  readonly picture: BotPicture;
  readonly alone: boolean;
  readonly onOpen: () => void;
}) {
  // A long conversation has every message in the page, and must not ask for all of its pictures at once.
  const [tile, near] = useNear<HTMLDivElement>();
  const shown = useBotPicture(place, picture, "preview", near && online);
  return <PictureTile ref={tile} picture={picture} alone={alone} shown={shown} onOpen={onOpen} />;
}

function OpenPicture({
  place,
  online,
  picture,
  ...viewer
}: {
  readonly place: AttachmentPlace;
  readonly online: boolean;
  readonly picture: BotPicture;
  readonly position: number;
  readonly count: number;
  readonly onStep: (by: 1 | -1) => void;
  readonly onClose: () => void;
}) {
  const original = useBotPicture(place, picture, "original", online);
  const preview = useBotPicture(place, picture, "preview", online);
  return (
    <PictureViewer
      {...viewer}
      picture={picture}
      original={original}
      preview={preview.data}
      online={online}
      onSave={(data) => save(picture, data)}
    />
  );
}

function MessageFile({
  place,
  online,
  file,
}: {
  readonly place: AttachmentPlace;
  readonly online: boolean;
  readonly file: BotAttachment;
}) {
  const queries = useQueryClient();
  const saving = useMutation({
    ...botMutationPolicy,
    mutationFn: () => readBotAttachmentOnce(queries, place, file.id),
    onSuccess: (data) => save(file, data),
  });
  return (
    <FileRow
      file={file}
      saving={saving.isPending ? "saving" : saving.isError ? "failed" : "idle"}
      onSave={online && file.bytes.state === "kept" ? () => saving.mutate() : undefined}
    />
  );
}
