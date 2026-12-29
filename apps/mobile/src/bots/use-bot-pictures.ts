import { attachmentUploads } from "@sigo/bots/client";
import {
  ATTACHMENT_OVER_SIZE,
  ATTACHMENTS_NOT_WITH_AN_ANSWER,
  MAX_ATTACHMENT_BYTES,
  MAX_MESSAGE_ATTACHMENTS,
  TOO_MANY_ATTACHMENTS,
  type BotMessageInput,
} from "@sigo/bots/contract";
import type { BotActionTarget } from "@sigo/bots/headless";
import { useStore } from "@sigo/state/react";
import { useEffect, type ReactNode } from "react";
import { AppState } from "react-native";

import { useMessagePictures } from "../message-pictures.tsx";
import type { TrayPicture } from "../picture-tray.ts";
import { botPictureTrays, type BotPicturePlace } from "./bot-picture-trays.ts";

const LIMITS = {
  count: { max: MAX_MESSAGE_ATTACHMENTS, problem: TOO_MANY_ATTACHMENTS },
  // One that is larger is in the tray, and says so in its own place.
  size: { max: MAX_ATTACHMENT_BYTES },
};

/** `attachments_gone`: the computer no longer has what was uploaded, so another try uploads it again. */
export type MessageOutcome = "sent" | "not_sent" | "attachments_gone";

export interface BotPictures {
  readonly items: readonly TrayPicture[];
  /** At least one can go with the message. */
  readonly some: boolean;
  /** Send was pressed, and the message waits for its pictures. */
  readonly waiting: boolean;
  /** What is true of all of them. */
  readonly problem: string;
  readonly add: () => void;
  readonly remove: (id: string) => void;
  readonly retry: (id: string) => void;
  /**
   * Sends the words with the pictures, once those are uploaded, also when the person has left the page by then. `say`
   * never rejects.
   */
  readonly send: (
    text: string,
    clearWords: () => void,
    say: (message: BotMessageInput) => Promise<MessageOutcome>,
  ) => Promise<void>;
  readonly sheet: ReactNode;
}

/** The pictures and files of the next message in one conversation: Attachments that wait on the computer (ADR-0124). */
export function useBotPictures({
  target: { rpc },
  place,
  computerName,
  live,
}: {
  readonly target: Pick<BotActionTarget, "rpc">;
  readonly place: BotPicturePlace;
  readonly computerName: string;
  /** The computer answers. Until then the pictures wait. */
  readonly live: boolean;
}): BotPictures {
  const { botId, conversationId } = place;
  const tray = botPictureTrays.of(place);
  useEffect(() => {
    const uploads = attachmentUploads(rpc, { botId, conversationId }, computerName);
    tray.connect(
      live
        ? {
            // One that is far too large is not even read.
            upload: async (picture, signal, id) =>
              (picture.size ?? 0) > MAX_ATTACHMENT_BYTES
                ? { problem: ATTACHMENT_OVER_SIZE }
                : uploads.upload(picture, signal, `mobile_${id}`),
            discard: uploads.discard,
          }
        : undefined,
    );
  }, [tray, live, rpc, botId, conversationId, computerName]);
  useEffect(() => {
    // The system cuts the connection of an app that is not on the screen.
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") tray.retryAll();
    });
    return () => subscription.remove();
  }, [tray]);
  const waiting = useStore(tray.waiting, (value) => value);
  const { items, problem, add, remove, clearProblem, sheet } = useMessagePictures({
    tray,
    form: "original",
    limits: LIMITS,
  });

  return {
    items,
    some: items.some(({ state }) => state !== "unsaved"),
    waiting,
    problem,
    add,
    remove,
    retry: tray.retry,
    async send(text, clearWords, say) {
      if (tray.waiting.getState()) return;
      if (items.length === 0) {
        clearWords();
        await say({ text });
        return;
      }
      const batch = await tray.settle();
      // The words stay in the field as well. Without words, its only picture was not added and says why.
      if (batch === "left" || (!text && batch.length === 0)) return;
      clearProblem();
      clearWords();
      const outcome = await say({
        text,
        ...(batch.length > 0 && { attachmentIds: batch.map(({ savedAs }) => savedAs) }),
      });
      if (outcome !== "sent") tray.restore(batch, outcome === "attachments_gone");
    },
    sheet,
  };
}

/** What the tray says of all of its pictures while the words answer something. */
export function picturesProblem({ some, problem }: BotPictures, answers: boolean): string {
  return answers && some ? ATTACHMENTS_NOT_WITH_AN_ANSWER : problem;
}
