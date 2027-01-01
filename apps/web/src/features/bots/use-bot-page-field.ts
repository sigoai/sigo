import { useWaitingMessages, type WaitingMessagesView } from "@sigo/bots/headless";
import type { RefObject } from "react";

import { toast } from "../../ui/index.ts";
import { useBotDraft } from "./bot-draft-storage.ts";
import type { useBotPageConversation } from "./use-bot-page-conversation.ts";

/** What the message field of a Bot's page holds: the draft of the conversation that is open, or the message that is changed. */
export function useBotPageField(
  drafts: Parameters<typeof useBotDraft>[0],
  {
    draftOf,
    owner,
    routine,
  }: Pick<ReturnType<typeof useBotPageConversation>, "draftOf" | "owner" | "routine">,
  computerName: string,
  input: RefObject<HTMLTextAreaElement | null>,
): {
  readonly draft: string;
  readonly setDraft: ReturnType<typeof useBotDraft>[1];
  readonly waiting: WaitingMessagesView;
} {
  const [draft, setDraft] = useBotDraft(drafts, draftOf);
  const waiting = useWaitingMessages(owner.outgoing.waiting, {
    // The conversation of a Routine has a field of its own.
    conversation: routine ? "routine" : (draftOf ?? "main"),
    computerName,
    draft,
    onDraftChange: setDraft,
    onWrite: () => input.current?.focus(),
    onProblem: (text) => toast.error(text),
  });
  return { draft, setDraft, waiting };
}
