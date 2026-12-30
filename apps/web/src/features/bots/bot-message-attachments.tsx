import {
  attachmentParts,
  copyLeft,
  missingPictureReason,
  NOT_REMOVED,
  removeAttachmentQuestion,
  type BotAttachment,
  type BotAttachmentData,
  type BotPicture,
} from "@sigo/bots/contract";
import {
  botMutationPolicy,
  readBotAttachmentOnce,
  useBotPicture,
  useCopiesLeft,
  useRemoveBotAttachment,
  type AttachmentPlace,
} from "@sigo/bots/headless";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Fragment, useState } from "react";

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
  MessageNote,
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

type RemoveQuestion = ReturnType<typeof removeAttachmentQuestion>;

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
  const question = (attachment: BotAttachment) =>
    removeAttachmentQuestion({
      attachment,
      botName,
      computerName: reach.computerName,
      own: side === "end",
    });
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
      {pictures.map(({ id }) => (
        <CopyLeft key={id} place={place} attachmentId={id} side={side} />
      ))}
      {files.map((file) => (
        <Fragment key={file.id}>
          <AttachmentRow
            place={place}
            online={reach.online}
            file={file}
            question={question(file)}
          />
          <CopyLeft place={place} attachmentId={file.id} side={side} />
        </Fragment>
      ))}
      {open && (
        <OpenPicture
          place={place}
          online={reach.online}
          picture={open}
          position={position}
          count={shown.length}
          question={question(open)}
          onStep={(by) => setOpenId(shown[(position + by + shown.length) % shown.length]?.id)}
          onClose={() => setOpenId(undefined)}
        />
      )}
    </>
  );
}

/** On the device that removed it: Sigo could not make sure that a CLI has no copy. */
function CopyLeft({
  place,
  attachmentId,
  side,
}: {
  readonly place: AttachmentPlace;
  readonly attachmentId: string;
  readonly side: MessageSide;
}) {
  const text = copyLeft(useCopiesLeft(place, attachmentId));
  return (
    text && (
      <MessageNote side={side} slot="message-copy-left">
        {text}
      </MessageNote>
    )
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
  readonly question: RemoveQuestion;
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
        <RemoveAttachment
          place={place}
          attachmentId={picture.id}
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
function RemoveAttachment({
  place,
  attachmentId,
  question,
  online,
  onRemoved,
  onClose,
}: {
  readonly place: AttachmentPlace;
  readonly attachmentId: string;
  readonly question: RemoveQuestion;
  readonly online: boolean;
  readonly onRemoved: () => void;
  readonly onClose: () => void;
}) {
  const { pending, failed, remove } = useRemoveBotAttachment(place, attachmentId, onRemoved);
  return (
    <AlertDialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <AlertDialogContent
        data-slot="remove-attachment-dialog"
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
            {NOT_REMOVED}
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
  question,
}: {
  readonly place: AttachmentPlace;
  readonly online: boolean;
  readonly file: BotAttachment;
  /** Asked before it is removed. Without it, it is removed somewhere else. */
  readonly question?: RemoveQuestion;
}) {
  const [asking, setAsking] = useState(false);
  const usable = online && file.bytes.state === "kept";
  const queries = useQueryClient();
  const saving = useMutation({
    ...botMutationPolicy,
    mutationFn: () => readBotAttachmentOnce(queries, place, file.id),
    onSuccess: (data) => save(file, data),
  });
  return (
    <>
      <FileRow
        file={file}
        saving={saving.isPending ? "saving" : saving.isError ? "failed" : "idle"}
        onSave={usable ? () => saving.mutate() : undefined}
        onRemove={usable && question ? () => setAsking(true) : undefined}
      />
      {asking && question && (
        <RemoveAttachment
          place={place}
          attachmentId={file.id}
          question={question}
          online={online}
          onRemoved={() => setAsking(false)}
          onClose={() => setAsking(false)}
        />
      )}
    </>
  );
}
