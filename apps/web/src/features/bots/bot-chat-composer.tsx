import type { MessageOutcome } from "@sigo/bots/client";
import { ARCHIVED_CONVERSATION_LINE, type BotMessageInput } from "@sigo/bots/contract";
import { useBotReply, type BotAsk, type LocalTaskCard } from "@sigo/bots/headless";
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
import type { BotLocalTasks } from "./bots-api.ts";
import type { BotMessageImages } from "./use-message-images.ts";

export interface BotChatComposerProps extends Omit<
  BotChatTopProps,
  "ask" | "steps" | "keys" | "onAnswerTask" | "hasTerminal"
> {
  readonly inputRef: RefObject<HTMLTextAreaElement | null>;
  readonly asks: readonly BotAsk[];
  readonly tasks: Pick<BotLocalTasks, "answer" | "outcomeOf" | "hasTerminal">;
  readonly skills: readonly SkillSummary[];
  readonly answering: boolean;
  readonly stopping: boolean;
  readonly draft: string;
  readonly onDraftChange: (value: string) => void;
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
  draft,
  onDraftChange,
  archived = false,
  changesTo,
  onChangesTo,
  images,
  onSend,
  onReplyCard,
  onStop,
  ...top
}: BotChatComposerProps) {
  const { bot, block, canReadLive, modelReadiness } = top;
  const ask = block === "quota" || changesTo ? undefined : asks[0];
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
  // An answer needs no model of the Bot; a message does.
  const held =
    !canReadLive ||
    block === "quota" ||
    block === "offline" ||
    top.answerPending ||
    (!answers &&
      (block === "paused" || (modelReadiness !== undefined && modelReadiness.state !== "ready")));
  const shown = { ...top, ask };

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
          changesTo && {
            text: `Changes to ${changesTo.task.title}`,
            clear: "Do not request changes",
            onClear: () => onChangesTo(undefined),
          }
        }
        // There is no button that brings it back first (decision 0238).
        note={archived ? ARCHIVED_CONVERSATION_LINE : undefined}
        ticked={ticked}
        actions={<BotSkillActions skills={skills} draft={draft} onDraftChange={onDraftChange} />}
        // What was written stays while it cannot be sent.
        sendDisabled={held}
        value={draft}
        onValueChange={onDraftChange}
        {...(placeholder !== undefined && { placeholder })}
        images={messageFieldImages(images, {
          botName: bot.name,
          online: canReadLive,
          answers,
          onChangeModel: top.onOpenModelSettings,
        })}
        onSend={(text) => {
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
}: Pick<BotChatComposerProps, "skills" | "draft" | "onDraftChange">) {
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
