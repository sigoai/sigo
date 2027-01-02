import type { BotConversationStore } from "@sigo/bots/client";
import {
  aboutTaskDraft,
  cancelTaskQuestion,
  localTaskPage,
  taskDetailsView,
  type BotSummary,
  type CoreTerminalRef,
  type LocalTask,
  type LocalTaskResultRow,
  type MessageWait,
  type TaskWorkRef,
} from "@sigo/bots/contract";
import {
  resultChanges,
  useTaskActions,
  splitTaskMessages,
  useTaskConversation,
  type LocalTaskCard,
  type LocalTaskCards,
  type BotActionTarget,
  type ReviewChangesRef,
} from "@sigo/bots/headless";
import { Check, Circle, Ellipsis } from "lucide-react";
import { useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import {
  cn,
  confirm,
  DelegatedAnswers,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  TaskFields,
  toast,
} from "../../ui/index.ts";
import { useNow } from "../../ui/lib/clock.tsx";
import { usePersonLooks } from "../../ui/lib/person-looks.ts";
import { BOT_HOME_BAR_TITLE_CLASS, BotHomeCardBar, BotHomeCardBody } from "./bot-home-card.tsx";
import { BOT_HOME_TITLES } from "./bot-home-view.ts";
import { AttachmentRow } from "./bot-message-attachments.tsx";
import {
  BOT_SETTINGS_PILL_ACTION_CLASS,
  BotSettingsPageRow,
  BotSettingsSection,
} from "./bot-settings-section.tsx";
import { showMessage } from "./linked-message.ts";
import { Moment } from "./task-moment.tsx";
import { TellAboutTask } from "./tell-about-task.tsx";
import type { FindLinkedMessage } from "./use-bot-page-links.ts";
import type { useLivePreview } from "./use-live-preview.ts";

const newOperationId = () => `web_${crypto.randomUUID()}`;

const HEADING = "m-0 flex-1 text-label font-medium text-fg-muted";

/**
 * One Task (DeskBotMaterials `view=task`, decision 0225): what it is, when it is done, and one line of time from now
 * back to the start.
 */
export function LocalTaskView({
  target,
  bot,
  task,
  computerName,
  offline,
  waitsFor,
  livePreview,
  onBack,
  onTell,
  onShowInChat,
  onOpenTerminal,
  onOpenWork,
  onOpenChanges,
  conversation,
  message,
  answers,
  onCorrect,
}: {
  readonly target: BotActionTarget;
  readonly bot: BotSummary;
  readonly task: LocalTask;
  /** The state of the Bot's page. What is said about the Task shows through it. */
  readonly conversation: BotConversationStore;
  /** The message about the Task that a link leads to. */
  readonly message?: FindLinkedMessage | undefined;
  /** What the Bot answered its agents, one card for each Attempt that asked. */
  readonly answers: readonly LocalTaskCard[];
  readonly onCorrect: LocalTaskCards["answer"];
  readonly computerName: string;
  readonly offline: boolean;
  /** What keeps a message on this device while it is offline. */
  readonly waitsFor: MessageWait;
  readonly livePreview: Pick<ReturnType<typeof useLivePreview>, "busyAttemptId" | "open">;
  readonly onBack: () => void;
  /** Leads to the message field, with the first words of a message about the Task. */
  readonly onTell: (draft: string) => void;
  /** Shows what it asks, which stands in the conversation. */
  readonly onShowInChat: () => void;
  readonly onOpenTerminal: (terminal: CoreTerminalRef) => void;
  /** Shows what the agent did, now that its terminal is gone. */
  readonly onOpenWork: (work: TaskWorkRef) => void;
  readonly onOpenChanges: (changes: ReviewChangesRef) => void;
}) {
  const now = useNow();
  const [editing, setEditing] = useState(false);
  const actions = useTaskActions(target, bot.id, newOperationId);
  const said = useTaskConversation(target, bot.id, conversation, task, {
    online: !offline,
    waitsFor,
    newOperationId,
    reading: usePersonLooks(),
  });
  const page = localTaskPage(
    task,
    {
      agent: bot.agentDriver,
      now,
      offline: offline ? computerName : undefined,
      botName: bot.name,
    },
    splitTaskMessages(said.content?.items, said.outgoing.waiting).past,
  );
  // Undefined once the Task is over: then there is nothing left to change.
  const details = taskDetailsView(task, {
    botName: bot.name,
    computer: computerName,
    now,
    offline,
  });
  const [latest] = page.moments;
  const moments = useRef<HTMLOListElement>(null);
  const linked = said.content && message?.(said.content.items, !offline);
  const showLinked = useEffectEvent(() => {
    if (linked?.found) showMessage(moments.current, linked.seq);
    linked?.onShown();
  });
  const linkedSeq = linked?.seq;
  useLayoutEffect(() => {
    if (linkedSeq) showLinked();
  }, [linkedSeq]);
  const { terminal, work } = page;

  async function cancel() {
    const { confirm: confirmText, keep, text, title } = cancelTaskQuestion(task, bot.name);
    const sure = await confirm({ title, description: text, confirmText, cancelText: keep });
    if (!sure) return;
    actions.cancel(task, {
      onError: () =>
        toast.error(`${computerName} did not confirm it. Check the connection and cancel again.`),
    });
  }

  /** The way to what its agent does. It has one place, so that it is found on every Task. */
  let look: ReactNode;
  if (terminal && !offline)
    look = <NextStep onPress={() => onOpenTerminal(terminal)}>Open terminal</NextStep>;
  else if (work) look = <NextStep onPress={() => onOpenWork(work)}>See what it did</NextStep>;

  /** The one thing to do about it now. */
  let next: ReactNode;
  if (details?.canTell && !offline && !task.conversationId)
    next = (
      <NextStep onPress={() => onTell(aboutTaskDraft(task.title))}>
        Tell {bot.name} what to do…
      </NextStep>
    );
  else if (task.state === "needs_you")
    // Beside the conversation its card is in sight already.
    next = (
      <NextStep onPress={onShowInChat} className="hidden in-data-[placement=over]:inline-flex">
        Show in chat
      </NextStep>
    );

  return (
    <>
      <BotHomeCardBar to={BOT_HOME_TITLES.tasks} onBack={onBack}>
        <h2 className={BOT_HOME_BAR_TITLE_CLASS}>{BOT_HOME_TITLES.tasks}</h2>
        {details && !offline && !editing && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={`More for ${page.title}`}
                className="right-rail-icon-btn"
              >
                <Ellipsis aria-hidden="true" className="size-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {details.canEdit && (
                <DropdownMenuItem onSelect={() => setEditing(true)}>Edit…</DropdownMenuItem>
              )}
              <DropdownMenuItem variant="destructive" onSelect={() => void cancel()}>
                Cancel Task…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </BotHomeCardBar>
      <BotHomeCardBody className="gap-5 pr-2 pl-4 text-body text-fg">
        {editing && details ? (
          <div>
            {/* Whoever works on it now may not hear of the change. */}
            {details.says && !details.canTell && (
              <p className="m-0 text-pretty text-fg-muted">{details.says}</p>
            )}
            <TaskFields
              view={details}
              onSave={(words) => actions.save(task, words)}
              onDone={() => setEditing(false)}
            />
          </div>
        ) : (
          <>
            <div>
              <h3 className="m-0 text-title font-semibold text-pretty">{page.title}</h3>
              {page.about && (
                <p className="m-0 mt-1 text-pretty whitespace-pre-wrap text-fg-muted">
                  {page.about}
                </p>
              )}
              {details?.offline && <p className="m-0 mt-2 text-fg-muted">{details.offline}</p>}
              {look && <div className="mt-3">{look}</div>}
              {latest?.key !== "now" && next && <div className="mt-3">{next}</div>}
            </div>
            {page.checks.length > 0 && (
              <section aria-label="Done when">
                <div className="mb-1 flex">
                  <h4 className={HEADING}>Done when</h4>
                  {page.checked && (
                    <span className="text-label text-fg-muted tabular-nums">{page.checked}</span>
                  )}
                </div>
                <ul className="m-0 list-none p-0">
                  {page.checks.map(({ text, met }) => (
                    <li key={text} className="flex gap-2.5 py-1.25">
                      {met ? (
                        <Check
                          role="img"
                          aria-label="Met"
                          className="mt-0.5 size-4 flex-none text-status-done"
                        />
                      ) : (
                        <Circle
                          role="img"
                          aria-label="Not met"
                          className="mt-0.5 size-4 flex-none text-line-control"
                        />
                      )}
                      <span className="min-w-0 flex-1 text-pretty">{text}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {task.attachments && (
              <section aria-label="Files, only you see them">
                <div className="mb-1.5 flex">
                  <h4 className={HEADING}>Files</h4>
                  <span className="text-label text-fg-muted">Only you</span>
                </div>
                <div className="flex flex-col gap-1.5">
                  {task.attachments.map(({ conversationId, attachment }) => (
                    <AttachmentRow
                      key={attachment.id}
                      place={{ target, botId: bot.id, conversationId }}
                      online={!offline}
                      file={attachment}
                    />
                  ))}
                </div>
              </section>
            )}
            {page.result && (
              <Result
                result={page.result}
                previewBusy={livePreview.busyAttemptId === page.result.attemptId}
                onOpenChanges={onOpenChanges}
                onOpenPreview={offline ? undefined : livePreview.open}
              />
            )}
            {(page.moments.length > 0 || task.conversationId) && (
              <section aria-label="What happened">
                <h4 className={cn(HEADING, "mb-2")}>What happened</h4>
                {task.conversationId && (
                  <TellAboutTask
                    bot={bot}
                    reach={{ target, online: !offline, computerName }}
                    said={said}
                  />
                )}
                <ol ref={moments} className="m-0 list-none p-0">
                  {page.moments.map((moment, place) => (
                    <Moment
                      key={moment.key}
                      moment={moment}
                      bot={bot}
                      last={place === page.moments.length - 1}
                    >
                      {moment.key === "now" && next}
                      {answers.map(
                        (card) =>
                          card.kind === "answers" &&
                          card.key === `${task.id}:answers:${moment.answersOf}` && (
                            <DelegatedAnswers
                              key={card.key}
                              answers={card.view}
                              botName={bot.name}
                              onCorrect={(answer) => onCorrect(card, answer)}
                            />
                          ),
                      )}
                    </Moment>
                  ))}
                </ol>
              </section>
            )}
          </>
        )}
      </BotHomeCardBody>
    </>
  );
}

function NextStep({
  onPress,
  className,
  children,
}: {
  readonly onPress: () => void;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onPress}
      className={cn(BOT_SETTINGS_PILL_ACTION_CLASS, className)}
    >
      {children}
    </button>
  );
}

/** What it left behind, while there is something to open. */
function Result({
  result,
  previewBusy,
  onOpenChanges,
  onOpenPreview,
}: {
  readonly result: LocalTaskResultRow;
  readonly previewBusy: boolean;
  readonly onOpenChanges: (changes: ReviewChangesRef) => void;
  readonly onOpenPreview: ReturnType<typeof useLivePreview>["open"] | undefined;
}) {
  const changes = resultChanges(result);
  const { attemptId, captured, preview } = result;
  if (!changes && !preview) return null;
  return (
    <BotSettingsSection label="Result" quiet lined className="-mx-2">
      {changes && captured && (
        <BotSettingsPageRow
          title={
            captured.totalFiles === 1 ? "1 file changed" : `${captured.totalFiles} files changed`
          }
          value={
            <span className="tabular-nums">
              <span className="text-fg-diff-added">+{captured.addedLines}</span>{" "}
              <span className="text-fg-diff-removed">{`\u2212${captured.removedLines}`}</span>
            </span>
          }
          data-slot="bot-result-changes"
          onOpen={() => onOpenChanges(changes)}
        />
      )}
      {preview && (
        <BotSettingsPageRow
          title={preview.asleep ? "Wake and open the preview" : "Open the preview"}
          data-slot="bot-result-preview"
          disabled={previewBusy || !onOpenPreview}
          onOpen={() => onOpenPreview?.({ attemptId, preview })}
        />
      )}
    </BotSettingsSection>
  );
}
