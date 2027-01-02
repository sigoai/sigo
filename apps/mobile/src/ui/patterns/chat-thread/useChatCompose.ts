import { withTextBack, type ChatSnapshot, type ChatTerminal } from "@sigo/conversations/client";
import { ChatRefusalCode, type ChatPanel, type ChatQuestion } from "@sigo/daemon-protocol";
import { useState, type Dispatch, type SetStateAction } from "react";

import { softTap } from "../../foundation/softTap.ts";
import type { ChatAnswering } from "../request-card/useChatAnswer.ts";
import type { AttachWay } from "./ChatField.tsx";
import type { ChatPicture } from "./ChatPictures.tsx";
import { sayNotSent } from "./sayNotSent.ts";

/** The pictures that go with the next message, uploaded as they are added. */
export interface ChatPictureDraft {
  readonly items: readonly ChatPicture[];
  /** Takes them out for a message that goes, and returns what puts them back if it did not. */
  readonly take: () => () => void;
  readonly remove: (id: string) => void;
  /** Adds one from there; without a way it asks for one. */
  readonly add: (way?: AttachWay) => void;
  /** Why the last one is not here. */
  readonly problem: string;
}

export interface ChatDraft {
  readonly draft: string;
  readonly onDraftChange: Dispatch<SetStateAction<string>>;
  readonly pictures?: ChatPictureDraft | undefined;
  /** Keeps a message that left the field on the device until the returned function is called. */
  readonly keepSent?: ((message: string) => () => void) | undefined;
}

/** What the message field holds and what Send does with it: a message, an answer, or text for the agent's screen. */
export function useChatCompose({
  chat,
  snapshot,
  offline,
  agentName,
  question,
  answering,
  panel,
  draft,
  onDraftChange,
  pictures,
  keepSent,
  onSent,
}: ChatDraft & {
  readonly chat: ChatTerminal | undefined;
  readonly snapshot: ChatSnapshot;
  /** The account says that the computer is offline. */
  readonly offline: boolean;
  readonly agentName: string;
  /** The question on the card. */
  readonly question: ChatQuestion | undefined;
  readonly answering: ChatAnswering;
  readonly panel: ChatPanel | undefined;
  /** A message goes out: the keyboard goes and the conversation follows it. */
  readonly onSent: () => void;
}) {
  // What is typed for one screen of the agent stays out of the message's draft, which is kept on the device.
  const [typed, setTyped] = useState({ panelId: "", text: "" });
  const [problem, setProblem] = useState("");
  /** The person took text of the terminal that nobody sent into the field. */
  const [edits, setEdits] = useState(false);
  const [stopping, setStopping] = useState(false);

  // The chat keeps it, so it is also here for who comes back after the message failed.
  const { notSent } = snapshot;
  const unsent = notSent?.code === ChatRefusalCode.DRAFT ? notSent.draft : undefined;
  const items = pictures?.items ?? [];
  const answers = question !== undefined && (question.ownWords || answering.ticked.length > 0);
  const value = panel ? (typed.panelId === panel.id ? typed.text : "") : draft;
  const text = value.trim();
  const live = snapshot.connection === "live" && snapshot.state?.mayType === true;
  // While the connection comes back a message may leave already: the call waits for it, and gives the words back when
  // it does not come. A question or a screen may have changed meanwhile, so those wait.
  const sends =
    live ||
    (!offline &&
      !panel &&
      question === undefined &&
      snapshot.connection === "waiting" &&
      snapshot.state?.mayType === true);
  const pending = items.some(({ savedAs, failed }) => savedAs === undefined && !failed);
  // The agent may speak before the computer confirms the first message still in the field.
  const sendingFirst =
    snapshot.sent.some((sent) => sent.text === text) &&
    !snapshot.state?.rows.some((row) => row.kind.case === "you");
  const canSend =
    sends &&
    (panel
      ? value !== ""
      : answers
        ? answering.ready && (answering.ticked.length > 0 || text !== "")
        : !sendingFirst &&
          (text !== "" || items.length > 0) &&
          items.every(({ savedAs }) => savedAs !== undefined));

  function setValue(next: SetStateAction<string>) {
    setProblem("");
    if (notSent && unsent === undefined) chat?.setNotSent(undefined);
    if (!panel) return onDraftChange(next);
    setTyped({ panelId: panel.id, text: typeof next === "function" ? next(value) : next });
  }

  async function sendMessage(message: string, replaceDraft = false, withPictures = items) {
    if (!chat || !sends) return;
    setProblem("");
    setEdits(false);
    softTap();
    onSent();
    const paths = withPictures.flatMap(({ savedAs }) => savedAs ?? []);
    const giveBack = withPictures.length > 0 ? pictures?.take() : undefined;
    const arrived = keepSent?.(message);
    const refusal = await chat.send({ text: message, images: paths, replaceDraft });
    arrived?.();
    if (!refusal) return;
    // A message that did not go in comes back for the person to send again or edit.
    onDraftChange((current) => withTextBack(current, message));
    giveBack?.();
    sayNotSent(chat, agentName, refusal.text);
  }

  async function submit() {
    if (!canSend) return;
    if (panel) {
      setTyped({ panelId: panel.id, text: "" });
      const refusal = await chat?.press(panel.id, { text: value });
      if (!refusal) return;
      setTyped((now) =>
        now.panelId === panel.id && now.text === "" ? { ...now, text: value } : now,
      );
      setProblem(refusal.text);
      return;
    }
    if (!answers) {
      onDraftChange("");
      return sendMessage(text, edits);
    }
    const words = question.ownWords ? text : "";
    if (words !== "") onDraftChange("");
    onSent();
    if (!(await answering.submit(words)) && words !== "")
      onDraftChange((current) => withTextBack(current, words));
  }

  return {
    value,
    setValue,
    problem:
      problem ||
      (unsent === undefined && notSent?.text) ||
      (panel || question ? "" : (pictures?.problem ?? "")),
    canSend,
    submit: () => void submit(),
    /** Sends one of the agent's own commands; pictures wait for the message they belong to. */
    run: live ? (command: string) => void sendMessage(command, false, []) : undefined,
    ticked: panel ? 0 : answering.ticked.length,
    waiting: pending ? "The picture is being sent" : undefined,
    /** Only a message takes pictures. */
    takesPictures: !panel && question === undefined,
    placeholder: panel
      ? "Type into this screen"
      : question?.ownWords
        ? answering.ticked.length > 0
          ? "Or your own words"
          : "Or answer in your own words"
        : `Message ${agentName}`,
    /** What one could write first, in the agent's own words: shown in place of the placeholder. */
    example:
      !panel && !question && snapshot.state?.status.phase.case === "notStarted"
        ? snapshot.state.status.phase.value.example
        : "",
    stop:
      live && snapshot.state?.status.phase.case === "working" && text === "" && items.length === 0
        ? () => {
            if (!chat || stopping) return;
            setStopping(true);
            setProblem("");
            void chat.stop().then((refusal) => {
              setStopping(false);
              if (refusal) setProblem(refusal.text);
            });
          }
        : undefined,
    /**
     * The terminal has text that was not sent: send this message in its place, or take that text into the field. While
     * nothing can be sent, the card says that instead.
     */
    unsent:
      unsent === undefined || !sends
        ? undefined
        : {
            text: unsent,
            replace: () => {
              onDraftChange("");
              void sendMessage(text, true);
            },
            edit: () => {
              onDraftChange(unsent);
              chat?.setNotSent(undefined);
              setEdits(true);
            },
          },
  };
}

export type ChatCompose = ReturnType<typeof useChatCompose>;
