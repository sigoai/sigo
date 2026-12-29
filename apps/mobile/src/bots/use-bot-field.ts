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
  readonly bot: BotDraftTarget;
  readonly conversation: BotConversationActions;
  readonly computerName: string;
  readonly live: boolean;
  readonly voiceBackend: VoiceDictationBackend | undefined;
}) {
  const [draft, setDraft] = useBotDraft(bot);
  const pictures = useBotPictures({
    target,
    // Nothing is added before the Bot is there.
    place: { ...bot, conversationId: state.bot?.ownerConversationId ?? "" },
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
  }
  return { draft, setDraft, pictures, voice, forget };
}
