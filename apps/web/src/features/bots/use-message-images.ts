import type { BotMessageInput } from "@sigo/bots/contract";
import type { AttachmentPlace } from "@sigo/bots/headless";
import { useBotSeesImages } from "@sigo/model-access/headless";
import { useEffect, useRef, useState } from "react";

import { toast } from "../../ui/index.ts";
import { IMAGE_TYPES } from "../../ui/lib/image-types.ts";
import { imageAnew, useComposerImages, type ComposerImage } from "../../ui/use-composer-images.ts";
import { createBotDrafts, readBotDraft, writeBotDraft, type BotReference } from "./bot-drafts.ts";
import { botImageDestination } from "./bot-image-destination.ts";

/** Images that wait in the field of a conversation, by its ID. In memory only, as in a chat with an agent. */
const imageDrafts = createBotDrafts<readonly ComposerImage[]>();

function keepImages(bot: BotReference, conversationId: string, images: readonly ComposerImage[]) {
  writeBotDraft(imageDrafts, bot, conversationId, images.length > 0 ? images : undefined);
}

/** `attachments_gone`: the computer no longer has what was uploaded, so another try uploads it again. */
export type MessageOutcome = "sent" | "not_sent" | "attachments_gone";

/** The images of the next message in one conversation: added, uploaded, kept while they cannot go, and sent. */
export function useMessageImages({
  place,
  environmentId,
  botName,
  computerName,
  online,
}: {
  readonly place: AttachmentPlace;
  readonly environmentId: string;
  readonly botName: string;
  readonly computerName: string;
  readonly online: boolean;
}) {
  const { target, botId, conversationId } = place;
  const bot = { environmentId, botId };
  const [kept] = useState(() => readBotDraft(imageDrafts, bot, conversationId) ?? []);
  const [problem, setProblem] = useState<string>();
  const [waiting, setWaiting] = useState(false);
  const tray = useComposerImages(
    botImageDestination(place, { online, computerName }),
    kept,
    setProblem,
  );
  const { images } = tray;
  useEffect(() => {
    keepImages({ environmentId, botId }, conversationId, images);
  }, [environmentId, botId, conversationId, images]);
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  const seesImages = useBotSeesImages(
    target.environmentKey,
    target.rpc,
    botId,
    online && images.length > 0,
  );

  /** Pasted, picked or dropped; returns whether there was an image. */
  function add(files: readonly File[]): boolean {
    if (files.length === 0) return false;
    const other = files.some(({ type }) => !IMAGE_TYPES.includes(type));
    setProblem(other ? `${botName} does not take this type.` : undefined);
    return tray.add(files);
  }

  function remove(id: string) {
    setProblem(undefined);
    tray.remove(id);
  }

  /** Sends the words with the images, once those are uploaded. `say` never rejects. */
  async function send(
    text: string,
    clearWords: () => void,
    say: (message: BotMessageInput) => Promise<MessageOutcome>,
  ): Promise<void> {
    if (waiting) return;
    setWaiting(true);
    const batch = await tray.settle();
    setWaiting(false);
    if (typeof batch === "string") {
      toast.info(`Not sent yet. Your message to ${botName} is still in its field.`);
      return;
    }
    // Its only image was not added, and says why.
    if (!text && batch.length === 0) return;
    setProblem(undefined);
    clearWords();
    const outcome = await say({
      text,
      ...(batch.length > 0 && { attachmentIds: batch.map(({ savedAs }) => savedAs) }),
    });
    if (outcome === "sent") return;
    const back = outcome === "attachments_gone" ? batch.map(imageAnew) : batch;
    if (shown.current) tray.restore(back);
    // The conversation is off screen: they are there when it opens again.
    else {
      const since = readBotDraft(imageDrafts, bot, conversationId) ?? [];
      keepImages(bot, conversationId, [...back, ...since]);
    }
  }

  return {
    images,
    accept: tray.accept,
    /** At least one can go with the message. */
    some: images.some(({ state }) => state !== "unsaved"),
    waiting,
    problem,
    cannotSee: seesImages === false,
    add,
    remove,
    retry: tray.retry,
    send,
  };
}

export type BotMessageImages = ReturnType<typeof useMessageImages>;
