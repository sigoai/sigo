import type { MessageOutcome } from "@sigo/bots/client";
import {
  ARCHIVED_CONVERSATION_LINE,
  beforeItWaits,
  limitBeforeItWaits,
  MESSAGE_ACTIONS,
  type BotMessageInput,
  type MessageWait,
} from "@sigo/bots/contract";
import {
  useBotReply,
  type BotAsk,
  type LocalTaskCard,
  type WaitingMessagesView,
} from "@sigo/bots/headless";
import type { SkillSummary } from "@sigo/skills/contract";
import {
  applySlashSkillSelection,
  filterSlashSkills,
  parseSlashSkillInvocation,
  slashSuggestionsForDraft,
} from "@sigo/skills/headless";
import type { RefObject } from "react";

import { DropdownMenuItem, DropdownMenuLabel, MessageComposer } from "../../ui/index.ts";
import { SlashSkillMenu } from "../skills/slash-skill-menu.tsx";
import { BotChatTop, hasBotChatTop, type BotChatTopProps } from "./bot-chat-top.tsx";
import { messageFieldImages } from "./bot-message-images.tsx";
import { aboutEditing, INSTEAD_OF_OLD } from "./bot-waiting-field.tsx";
import type { BotLocalTasks } from "./bots-api.ts";
import { useKeepingDevice } from "./keeping-device.ts";
import type { BotMessageImages } from "./use-message-images.ts";

export interface BotChatComposerProps extends Omit<
  BotChatTopProps,
  "ask" | "question" | "steps" | "keys" | "onAnswerTask" | "hasTerminal"
> {
  readonly inputRef: RefObject<HTMLTextAreaElement | null>;
  readonly asks: readonly BotAsk[];
  readonly tasks: Pick<BotLocalTasks, "answer" | "outcomeOf" | "hasTerminal">;
  readonly skills: readonly SkillSummary[];
  readonly answering: boolean;
  readonly stopping: boolean;
  /** What the field holds, and the messages that wait. */
  readonly waiting: WaitingMessagesView;
  /** Something waits already, and says itself for what. */
  readonly waits: boolean;
  /** What keeps the next message on this device while the computer is away. */
  readonly waitsFor: MessageWait;
  /** The conversation is archived, and the next message in it brings it back to the list. */
  readonly archived?: boolean;
  /** The result whose `Request changes…` was pressed: the next words are for it. */
  readonly changesTo: LocalTaskCard | undefined;
  readonly onChangesTo: (card: LocalTaskCard | undefined) => void;
  readonly images: BotMessageImages;
  readonly onSend: (message: BotMessageInput) => Promise<MessageOutcome>;
  /** Answers the question of the Bot with words. */
  readonly onReplyCard: (cardId: string, text: string) => void;
  readonly onStop: () => void;
}

/**
 * The bottom of a Bot's conversation: one card with what is asked and the message field (DeskBotChat board, decision
 * 0225). What is written belongs to what is asked, and the field says so.
 */
export function BotChatComposer({
  inputRef,
  asks,
  tasks,
  skills,
  answering,
  stopping,
  waiting,
  waits,
  waitsFor,
  archived = false,
  changesTo: resultToChange,
  onChangesTo,
  images,
  onSend,
  onReplyCard,
  onStop,
  ...top
}: BotChatComposerProps) {
  const { bot, block, canReadLive, modelReadiness } = top;
  const { draft, onDraftChange, editing } = waiting;
  const { device } = useKeepingDevice(bot.name);
  // A message that is changed has the field to itself.
  const changesTo = editing ? undefined : resultToChange;
  const ask = block === "quota" || changesTo || editing ? undefined : asks[0];
  const question =
    ask || top.proposal || top.claimedWebhookUrl || changesTo ? undefined : waiting.question;
  const { steps, answers, ticked, placeholder, send, answerTask } = useBotReply({
    ask,
    tasks,
    changesTo,
    onChangesTo,
    draft,
    onDraftChange,
    onSend: (text) => void onSend({ text }),
    onReplyCard,
    onAnswerCard: top.onAnswerCard,
  });
  const away = !canReadLive || block === "quota" || block === "offline";
  // Words wait on this device while the computer is away. An answer and a file need it. Without a model, or while the
  // Bot is paused, a message waits on the computer.
  const held = !editing && (away ? answers || images.some : top.answerPending);
  // A limit ends by itself, so it is a line and no card (0272).
  const limit = away ? undefined : limitBeforeItWaits(modelReadiness);
  const shown = { ...top, ask, question, ...(limit && { modelReadiness: undefined }) };
  // Once something waits, the line under it says so, and the time of the Cloud computer has a card.
  const ahead = away && block !== "quota" && !editing && !answers && (!waits || images.some);
  let note = archived ? ARCHIVED_CONVERSATION_LINE : undefined;
  if (ahead)
    note = beforeItWaits(waitsFor, {
      computerName: top.computerName,
      device,
      files: images.some,
    });
  const limited = limit !== undefined && !waits && !editing && !answers;
  if (limited) note = limit;

  return (
    // The session Chat's reading column (DeskBotChat board). What waits scrolls inside, so the field stays on the screen.
    <div className="mx-auto box-border flex max-h-[85%] min-h-0 w-full max-w-180 flex-col gap-2 px-5 pt-1 pb-5">
      {!answers && (
        <SlashSkillMenu
          suggestions={slashSuggestionsForDraft(draft, skills)}
          onSelect={(skill) => onDraftChange(applySlashSkillSelection(skill.slug, draft))}
        />
      )}
      <MessageComposer
        inputRef={inputRef}
        name={bot.name}
        top={
          !changesTo &&
          !editing &&
          hasBotChatTop(shown) && (
            <BotChatTop
              {...shown}
              steps={steps}
              keys={!draft.trim()}
              hasTerminal={tasks.hasTerminal}
              onAnswerTask={answerTask}
            />
          )
        }
        about={
          changesTo
            ? {
                text: `Changes to ${changesTo.task.title}`,
                clear: "Do not request changes",
                onClear: () => onChangesTo(undefined),
              }
            : aboutEditing(waiting)
        }
        // There is no button that brings an archived conversation back first (decision 0238).
        note={note}
        noteAction={
          ahead && block === "offline" && waitsFor.kind === "computer" && !images.some
            ? { label: "Move to the cloud\u2026", run: top.onMoveToCloud }
            : limited
              ? { label: MESSAGE_ACTIONS.use_another_model, run: top.onOpenModelSettings }
              : undefined
        }
        ticked={ticked}
        actions={<BotSkillActions skills={skills} draft={draft} onDraftChange={onDraftChange} />}
        // What was written stays while it cannot be sent.
        sendDisabled={held}
        value={draft}
        onValueChange={onDraftChange}
        placeholder={placeholder ?? (question && INSTEAD_OF_OLD)}
        // What is in the tray stays there for the next message.
        images={
          editing
            ? undefined
            : messageFieldImages(images, {
                botName: bot.name,
                online: canReadLive,
                answers,
                onChangeModel: top.onOpenModelSettings,
              })
        }
        onSend={(text) => {
          const how = { asked: question !== undefined, withFiles: images.some };
          if (!answers && waiting.take(text, how)) return "waits";
          if (answers || !images.some) return send(text);
          void images.send(text, () => onDraftChange(""), onSend);
          return "waits";
        }}
        onStop={canReadLive && !answers && (answering || stopping) ? onStop : undefined}
        stopping={stopping}
      />
    </div>
  );
}

export function BotSkillActions({
  skills,
  draft,
  onDraftChange,
}: Pick<BotChatComposerProps, "skills"> & {
  readonly draft: string;
  readonly onDraftChange: (value: string) => void;
}) {
  const enabledSkills = filterSlashSkills(skills, "");
  return (
    <>
      <DropdownMenuLabel>Skills</DropdownMenuLabel>
      {enabledSkills.length === 0 && (
        <DropdownMenuItem disabled>No skills enabled</DropdownMenuItem>
      )}
      {enabledSkills.map((skill) => (
        <DropdownMenuItem
          key={skill.id}
          onSelect={() =>
            onDraftChange(
              parseSlashSkillInvocation(draft)
                ? applySlashSkillSelection(skill.slug, draft)
                : `/${skill.slug} ${draft.trimStart()}`,
            )
          }
        >
          <span className="font-mono">/{skill.slug}</span>
          {skill.tainted && <span className="text-label text-status-attention">Untrusted</span>}
        </DropdownMenuItem>
      ))}
    </>
  );
}
