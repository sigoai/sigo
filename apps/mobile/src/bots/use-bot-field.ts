import { NEW_BOT_CONVERSATION } from "@sigo/bots/contract";

import {
  mergeDictatedDraft,
  useVoiceDictation,
  type VoiceDictationBackend,
} from "../dictation/voice-dictation.ts";
import { useBotDraft, type BotDraftTarget } from "../terminal-drafts.ts";
import { botPictureTrays } from "./bot-picture-trays.ts";
import type { BotConversationActions } from "./use-bot-conversation.ts";
import { useBotPictures } from "./use-bot-pictures.ts";

/** What the message field of a Bot's chat holds: words, pictures, and the voice that writes words. */
export function useBotField({
  bot,
  conversation: { state, target },
  computerName,
  live,
  voiceBackend,
}: {
  /** With the conversation of this page, when that is not Main. */
  readonly bot: BotDraftTarget;
  readonly conversation: BotConversationActions;
  readonly computerName: string;
  readonly live: boolean;
  readonly voiceBackend: VoiceDictationBackend | undefined;
}) {
  const [draft, setDraft] = useBotDraft(bot);
  // Nothing is added before the Bot is there.
  const mainId = state.bot?.ownerConversationId ?? "";
  const pictures = useBotPictures({
    target,
    place: { ...bot, conversationId: bot.conversationId ?? mainId },
    // What comes with the first message of a new conversation waits in the Main conversation.
    ...(bot.conversationId === NEW_BOT_CONVERSATION && { waitsIn: mainId }),
    computerName,
    live,
  });
  const voice = useVoiceDictation({
    backend: voiceBackend,
    // Decision 0053: what was said is written into the field, and never sent by itself.
    onTranscript: (transcript) => setDraft((current) => mergeDictatedDraft(current, transcript)),
  });
  /** The Bot is gone. */
  function forget() {
    setDraft("");
    botPictureTrays.forgetBot(bot);
    target.outgoing(bot.botId).forget();
  }
  return { draft, setDraft, pictures, voice, forget };
}
