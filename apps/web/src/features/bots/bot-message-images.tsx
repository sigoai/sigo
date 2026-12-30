import { ATTACHMENTS_NOT_WITH_AN_ANSWER } from "@sigo/bots/contract";
import type { AttachmentPlace } from "@sigo/bots/headless";
import type { ReactNode } from "react";

import { AttachmentDropArea, BotAttachmentTray, type MessageImages } from "../../ui/index.ts";
import { useMessageImages, type BotMessageImages } from "./use-message-images.ts";

/** A conversation with a Bot that takes images and files: dropped anywhere on it, and in the message field that it holds. */
export function BotMessageImagesArea({
  children,
  ...conversation
}: {
  readonly place: AttachmentPlace;
  readonly field?: string | undefined;
  readonly environmentId: string;
  readonly botName: string;
  readonly computerName: string;
  readonly online: boolean;
  readonly children: (images: BotMessageImages) => ReactNode;
}) {
  const images = useMessageImages(conversation);
  return (
    <AttachmentDropArea onFiles={images.waiting ? undefined : images.add}>
      {children(images)}
    </AttachmentDropArea>
  );
}

/** The images and files as the message field shows and sends them. */
export function messageFieldImages(
  images: BotMessageImages,
  {
    botName,
    online,
    answers,
    onChangeModel,
  }: {
    readonly botName: string;
    readonly online: boolean;
    /** The words answer something, and an answer takes nothing with it. */
    readonly answers: boolean;
    readonly onChangeModel: () => void;
  },
): MessageImages {
  return {
    tray: (
      <BotAttachmentTray
        images={images.images}
        online={online}
        waiting={images.waiting}
        problem={answers && images.some ? ATTACHMENTS_NOT_WITH_AN_ANSWER : images.problem}
        blind={images.cannotSee ? { botName, onChangeModel } : undefined}
        onRemove={images.remove}
        onRetry={images.retry}
      />
    ),
    some: images.some && !answers,
    waiting: images.waiting,
    onAdd: images.add,
  };
}
