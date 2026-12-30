import { createUploadTray, sendWithAttachments, type MessageOutcome } from "@sigo/bots/client";
import type { BotMessageInput } from "@sigo/bots/contract";
import type { AttachmentPlace } from "@sigo/bots/headless";
import { useBotSeesImages } from "@sigo/model-access/headless";
import { useStore } from "@sigo/state/react";
import { useEffect, useState } from "react";

import { toast } from "../../ui/index.ts";
import { isImage, useComposerImages, type ComposerTray } from "../../ui/use-composer-images.ts";
import { createBotDrafts, readBotDraft, writeBotDraft, type BotReference } from "./bot-drafts.ts";
import { BOT_ATTACHMENTS, botImageDestination } from "./bot-image-destination.ts";

/** What waits in the field of a conversation, by its ID. In memory only, as in a chat with an agent. */
const trays = createBotDrafts<ComposerTray>();

/** The same tray for as long as the document lives, so what did not go is there when the conversation opens again. */
function trayOf(bot: BotReference, conversationId: string): ComposerTray {
  const known = readBotDraft(trays, bot, conversationId);
  if (known) return known;
  const tray = createUploadTray<File>();
  writeBotDraft(trays, bot, conversationId, tray);
  return tray;
}

/** The images and files of the next message in one conversation: added, uploaded, kept while they cannot go, and sent. */
export function useMessageImages({
  place,
  environmentId,
  botName,
  computerName,
  online,
  field = place.conversationId,
}: {
  /** Where what is added waits for its message. */
  readonly place: AttachmentPlace;
  /** Whose message field it is, for a conversation that is not begun: that one waits in the Main conversation. */
  readonly field?: string | undefined;
  readonly environmentId: string;
  readonly botName: string;
  readonly computerName: string;
  readonly online: boolean;
}) {
  const { target, botId, conversationId } = place;
  const { rpc } = target;
  const [{ of, tray }, setHeld] = useState(() => ({
    of: field,
    tray: trayOf({ environmentId, botId }, field),
  }));
  const [problem, setProblem] = useState<string>();
  // Another conversation stands in the same message field, which keeps its focus.
  if (of !== field) {
    setHeld({ of: field, tray: trayOf({ environmentId, botId }, field) });
    setProblem(undefined);
  }
  const waiting = useStore(tray.waiting, (value) => value);
  const { images, add: addFiles, retry } = useComposerImages(tray, BOT_ATTACHMENTS, setProblem);
  useEffect(() => {
    if (!online) return;
    tray.connect(botImageDestination(rpc, { botId, conversationId }, computerName));
    return () => tray.connect(undefined);
  }, [tray, online, rpc, botId, conversationId, computerName]);
  const hasImage = images.some(isImage);
  const seesImages = useBotSeesImages(target.environmentKey, target.rpc, botId, online && hasImage);

  /** Pasted, picked or dropped; returns whether there was anything. `folder`: one was left out. */
  function add(files: readonly File[], folder = false): boolean {
    if (files.length === 0 && !folder) return false;
    setProblem(folder ? "A folder cannot be added. Choose the files in it." : undefined);
    addFiles(files);
    return true;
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
    if (tray.waiting.getState()) return;
    const outcome = await sendWithAttachments(tray, {
      text,
      onGoing() {
        setProblem(undefined);
        clearWords();
      },
      say,
    });
    if (outcome === "waits")
      toast.info(`Not sent yet. Your message to ${botName} is still in its field.`);
  }

  return {
    images,
    /** At least one can go with the message. */
    some: images.some(({ state }) => state !== "unsaved"),
    waiting,
    problem,
    cannotSee: hasImage && seesImages === false,
    add,
    remove,
    retry,
    send,
  };
}

export type BotMessageImages = ReturnType<typeof useMessageImages>;
