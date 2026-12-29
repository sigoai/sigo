import { createUploadTray } from "@sigo/bots/client";
import type { ChatTerminal } from "@sigo/conversations/client";
import {
  ChatRefusalCode,
  ChatRefusalSchema,
  createProto,
  type ChatRefusal,
} from "@sigo/daemon-protocol";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import type * as React from "react";

import { collapsed, expanded } from "./chat-composer-paste.ts";
import { withTextBack, type ChatDraftSlot, type ReturnedMessage } from "./chat-drafts.ts";
import { chatImageDestination } from "./chat-image-destination.ts";
import { AGENT_IMAGES, useComposerImages } from "./use-composer-images.ts";

/**
 * What is written in the message field, and why the last thing sent from it did not go in. It is kept for the next
 * composer of the conversation. What does not go in comes back; nothing is sent again by itself.
 */
export function useChatDraft(
  chat: ChatTerminal,
  draftSlot: ChatDraftSlot,
  input: React.RefObject<HTMLTextAreaElement | null>,
) {
  const [kept] = useState(() => draftSlot.read());
  const [text, setText] = useState(kept?.text ?? "");
  const [caret, setCaret] = useState(0);
  const [refusal, setRefusal] = useState<ChatRefusal | undefined>(kept?.refusal);
  /** The next message takes the place of the text that the terminal holds. */
  const [replaces, setReplaces] = useState(false);
  /** Send was pressed, and the message waits for its images. */
  const [waiting, setWaiting] = useState(false);
  const nextCaret = useRef<number | undefined>(undefined);
  const [tray] = useState(() => createUploadTray<File>(kept?.images));
  const images = useComposerImages(tray, AGENT_IMAGES, () => undefined);
  // What is not uploaded when the composer goes is in the draft, and the next one uploads it.
  useEffect(() => {
    tray.connect(chatImageDestination(chat, (problem) => setRefusal(notSent(problem))));
    return () => tray.connect(undefined);
  }, [tray, chat]);
  // Long pastes by number, while their stand-ins are in the draft.
  const pastes = useRef(new Map(kept?.pastes));

  // Every change is kept at once, so leaving the tab loses nothing.
  useEffect(() => {
    draftSlot.write({ text, pastes: new Map(pastes.current), images: images.images, refusal });
  }, [draftSlot, text, images.images, refusal]);
  const takeBack = useEffectEvent((back: ReturnedMessage) => {
    setText((current) => withTextBack(current, back.text));
    tray.restore(back.images);
    setRefusal(back.refusal);
  });
  useEffect(() => draftSlot.show((back) => takeBack(back)), [draftSlot]);
  // Puts the caret after inserted text once React has written the new draft.
  useLayoutEffect(() => {
    if (nextCaret.current === undefined || !input.current) return;
    input.current.setSelectionRange(nextCaret.current, nextCaret.current);
    nextCaret.current = undefined;
  });

  function write(next: string, at = next.length) {
    setText(next);
    setCaret(at);
    nextCaret.current = at;
  }

  /** The words to send, taken out of the field and of the kept draft at once: sending can close the view. */
  function take(): string {
    const words = expanded(text.trim(), pastes.current);
    pastes.current.clear();
    const { images: attached } = images;
    draftSlot.write({ text: "", pastes: new Map(), images: attached, refusal: undefined });
    write("");
    setRefusal(undefined);
    return words;
  }

  function giveBack(back: Partial<ReturnedMessage>) {
    draftSlot.giveBack({ text: "", images: [], refusal: undefined, ...back });
  }

  async function sendMessage(replaceDraft = replaces) {
    // One message waits for its images at a time; a second Send would take the same ones again.
    if (waiting || (!text.trim() && images.images.length === 0)) return;
    const words = take();
    setWaiting(true);
    const batch = await tray.settle();
    setWaiting(false);
    // Without one of its images the message would say something else. A failed upload has said why.
    if (batch === "unsaved") return setText((current) => withTextBack(current, words));
    if (batch === "left") return giveBack({ text: words, refusal: notSent(CLOSED_TOO_EARLY) });
    const paths = batch.map(({ savedAs }) => savedAs);
    const refused = await chat.send({ text: words, images: paths, replaceDraft });
    if (refused) return giveBack({ text: words, images: batch, refusal: refused });
    setReplaces(false);
  }

  async function runCommand(command: string) {
    take();
    const refused = await chat.send({ text: command });
    if (refused) giveBack({ text: command, refusal: refused });
  }

  return {
    text,
    caret,
    setCaret,
    images,
    waiting,
    refusal,
    setRefusal,
    write,
    take,
    giveBack,
    sendMessage,
    runCommand,
    /** The person typed. */
    type(next: string, at: number) {
      setText(next);
      setCaret(at);
      if (refusal?.code !== ChatRefusalCode.DRAFT) setRefusal(undefined);
    },
    /** A long paste stands in the draft as one label. Returns whether it did. */
    paste(pasted: string, from: number, to: number): boolean {
      const label = collapsed(pasted, pastes.current);
      if (label) write(text.slice(0, from) + label + text.slice(to), from + label.length);
      return label !== undefined;
    },
    /** Brings the terminal's unsent text here, ahead of what is written; sending replaces it there. */
    editTerminalText(unsent: string) {
      write(withTextBack(text, unsent));
      setReplaces(true);
      setRefusal(undefined);
    },
  };
}

const CLOSED_TOO_EARLY = "Not sent. The chat closed before the images were uploaded.";

const notSent = (text: string) =>
  createProto(ChatRefusalSchema, { code: ChatRefusalCode.NOT_SENT, text });
