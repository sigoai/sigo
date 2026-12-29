import {
  attachmentParts,
  missingPictureReason,
  PICTURE_NOT_REMOVED,
  removePictureQuestion,
  type BotAttachment,
  type BotAttachmentData,
  type BotPicture,
} from "@sigo/bots/contract";
import {
  botMutationPolicy,
  readBotAttachmentOnce,
  useBotPicture,
  useRemoveBotAttachment,
  type AttachmentPlace,
} from "@sigo/bots/headless";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  COMPACT_CONFIRM_CLASS,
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
  readonly computerName: string;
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
  botName,
}: {
  readonly reach: AttachmentReach;
  readonly message: Pick<AttachmentPlace, "botId" | "conversationId">;
  readonly attachments: readonly BotAttachment[] | undefined;
  readonly side: MessageSide;
  readonly botName: string;
}) {
  const [openId, setOpenId] = useState<string>();
  const { pictures, files } = attachmentParts(attachments);
  const place = { target: reach.target, botId, conversationId };
  // One that is removed while it is open closes.
  const shown = pictures.filter(({ bytes }) => bytes.state === "kept");
  const position = shown.findIndex(({ id }) => id === openId);
  const open = shown[position];
  return (
    <>
      {pictures.length > 0 && (
        <MessagePictures count={pictures.length} side={side}>
          {pictures.map((picture) => (
            <MessagePicture
              key={picture.id}
              place={place}
              reach={reach}
              picture={picture}
              alone={pictures.length === 1}
              onOpen={() => setOpenId(picture.id)}
            />
          ))}
        </MessagePictures>
      )}
      {files.map((file) => (
        <AttachmentRow key={file.id} place={place} online={reach.online} file={file} />
      ))}
      {open && (
        <OpenPicture
          place={place}
          online={reach.online}
          picture={open}
          position={position}
          count={shown.length}
          question={removePictureQuestion({
            botName,
            computerName: reach.computerName,
            own: side === "end",
          })}
          onStep={(by) => setOpenId(shown[(position + by + shown.length) % shown.length]?.id)}
          onClose={() => setOpenId(undefined)}
        />
      )}
    </>
  );
}

function MessagePicture({
  place,
  reach: { online, computerName },
  picture,
  alone,
  onOpen,
}: {
  readonly place: AttachmentPlace;
  readonly reach: AttachmentReach;
  readonly picture: BotPicture;
  readonly alone: boolean;
  readonly onOpen: () => void;
}) {
  // A long conversation has every message in the page, and must not ask for all of its pictures at once.
  const [tile, near] = useNear<HTMLDivElement>();
  const shown = useBotPicture(place, picture, "preview", near && online);
  return (
    <PictureTile
      ref={tile}
      picture={picture}
      alone={alone}
      shown={shown}
      missing={missingPictureReason(picture, { name: computerName, online })}
      onOpen={onOpen}
    />
  );
}

function OpenPicture({
  place,
  online,
  picture,
  question,
  ...viewer
}: {
  readonly place: AttachmentPlace;
  readonly online: boolean;
  readonly picture: BotPicture;
  readonly position: number;
  readonly count: number;
  readonly question: ReturnType<typeof removePictureQuestion>;
  readonly onStep: (by: 1 | -1) => void;
  readonly onClose: () => void;
}) {
  const original = useBotPicture(place, picture, "original", online);
  const preview = useBotPicture(place, picture, "preview", online);
  const [asking, setAsking] = useState(false);
  return (
    <>
      <PictureViewer
        {...viewer}
        picture={picture}
        original={original}
        preview={preview.data}
        online={online}
        onSave={(data) => save(picture, data)}
        onRemove={() => setAsking(true)}
      />
      {asking && (
        <RemovePicture
          place={place}
          pictureId={picture.id}
          question={question}
          online={online}
          onRemoved={viewer.onClose}
          onClose={() => setAsking(false)}
        />
      )}
    </>
  );
}

/** Asked once, because the bytes are gone for good (rule D10). */
function RemovePicture({
  place,
  pictureId,
  question,
  online,
  onRemoved,
  onClose,
}: {
  readonly place: AttachmentPlace;
  readonly pictureId: string;
  readonly question: ReturnType<typeof removePictureQuestion>;
  readonly online: boolean;
  readonly onRemoved: () => void;
  readonly onClose: () => void;
}) {
  const { pending, failed, remove } = useRemoveBotAttachment(place, pictureId, onRemoved);
  return (
    <AlertDialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <AlertDialogContent
        data-slot="remove-picture-dialog"
        className={COMPACT_CONFIRM_CLASS.content}
      >
        <AlertDialogHeader className={COMPACT_CONFIRM_CLASS.header}>
          <AlertDialogTitle className={COMPACT_CONFIRM_CLASS.title}>
            {question.title}
          </AlertDialogTitle>
          <AlertDialogDescription className={COMPACT_CONFIRM_CLASS.description}>
            {question.body}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {failed && (
          <p role="alert" className="m-0 text-body leading-5 text-danger">
            {PICTURE_NOT_REMOVED}
          </p>
        )}
        <AlertDialogFooter className={COMPACT_CONFIRM_CLASS.footer}>
          <AlertDialogCancel disabled={pending} className="bg-fill-strong font-medium">
            Cancel
          </AlertDialogCancel>
          <Button
            type="button"
            variant="destructive"
            className="font-semibold"
            disabled={!online}
            loading={pending}
            onClick={remove}
          >
            {pending ? "Removing…" : failed ? "Try again" : "Remove"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Not drawn here: a press saves it, also when it is a picture. */
export function AttachmentRow({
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
