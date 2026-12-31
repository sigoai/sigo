// One Task (IOSBotChat `task|taskDetails`, decision 0225): what it is, when it is done, and one line of time from now
// back to the start.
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
  type TaskMoment,
} from "@sigo/bots/contract";
import {
  resultChanges,
  useTaskActions,
  useTaskConversation,
  type BotActionTarget,
  type LivePreviewTarget,
  type LocalTaskCard,
  type LocalTaskCards,
  type OwnerConversation,
  type ReviewChangesRef,
} from "@sigo/bots/headless";
import { randomUUID } from "expo-crypto";
import { useState, type ReactNode } from "react";
import { Text, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import {
  AgentMark,
  BotAvatar,
  Button,
  Icon,
  SettingsGroup,
  SettingsRow,
  StateMark,
  useConfirmDestructive,
} from "../ui/index.ts";
import { TaskFields } from "../ui/patterns/bot-lend-card/TaskFields.tsx";
import { ChatField } from "../ui/patterns/chat-thread/ChatField.tsx";
import { useChatLook } from "../ui/patterns/chat-thread/useChatLook.ts";
import { DelegatedAnswers } from "../ui/patterns/review-card/DelegatedAnswers.tsx";
import { LocalTaskFiles } from "./bot-file-row.tsx";
import { HomeProblem, HomeSection, HomeText } from "./bot-home-parts.tsx";
import { BotReplyBubble } from "./bot-reply-bubble.tsx";

/** The conversation of the Bot, as its Tasks need it. Each of these leaves the sheet first. */
export interface LocalTaskPlace {
  readonly target: BotActionTarget;
  /** The state of the Bot's page. What is said about a Task shows through it. */
  readonly conversation: BotConversationStore;
  readonly cards: readonly LocalTaskCard[];
  /** Corrects what the Bot answered an agent. */
  readonly onCorrect: LocalTaskCards["answer"];
  readonly computer: string;
  readonly offline: boolean;
  /** Leads to the message field, with the first words of a message about the Task. */
  readonly onTell: (draft: string) => void;
  /** Shows what it asks, which stands in the conversation. */
  readonly onShowInChat: (taskId: string) => void;
  /** Undefined when this phone does not know the terminal. */
  readonly openTerminal: (terminal: CoreTerminalRef, title: string) => (() => void) | undefined;
  readonly onOpenChanges: (changes: ReviewChangesRef) => void;
  readonly onOpenPreview: (target: LivePreviewTarget) => void;
}

export function LocalTaskView({
  bot,
  task,
  now,
  place,
}: {
  readonly bot: BotSummary;
  readonly task: LocalTask;
  readonly now: number;
  readonly place: LocalTaskPlace;
}) {
  const { computer, offline, target } = place;
  const { heavy } = useChatLook();
  const [editing, setEditing] = useState(false);
  const [notCanceled, setNotCanceled] = useState(false);
  const actions = useTaskActions(target, bot.id, randomUUID);
  const confirm = useConfirmDestructive();
  const said = useTaskConversation(target, bot.id, place.conversation, task, {
    online: !offline,
    newOperationId: randomUUID,
  });
  const page = localTaskPage(
    task,
    {
      agent: bot.agentDriver,
      now,
      offline: offline ? computer : undefined,
      botName: bot.name,
    },
    said.content?.items,
  );
  // Undefined once the Task is over: then there is nothing left to change.
  const details = taskDetailsView(task, { botName: bot.name, computer, now, offline });
  const openTerminal = page.terminal && place.openTerminal(page.terminal, task.title);

  function cancel() {
    const question = cancelTaskQuestion(task, bot.name);
    confirm({
      title: question.title,
      message: question.text,
      confirmLabel: question.confirm,
      cancelLabel: question.keep,
      onConfirm: () => {
        setNotCanceled(false);
        actions.cancel(task, { onError: () => setNotCanceled(true) });
      },
    });
  }

  if (editing && details)
    return (
      <TaskFields
        view={details}
        onSave={(words) => actions.save(task, words)}
        onDone={() => setEditing(false)}
      />
    );

  /** The one thing to do about it now. */
  let next: ReactNode;
  if (details?.canTell && !offline && !task.conversationId)
    next = (
      <Next testID="bot-task-tell" onPress={() => place.onTell(aboutTaskDraft(task.title))}>
        {`Tell ${bot.name} what to do\u2026`}
      </Next>
    );
  else if (task.state === "needs_you")
    next = (
      <Next testID="bot-task-show" onPress={() => place.onShowInChat(task.id)}>
        Show in chat
      </Next>
    );
  else if (openTerminal && !offline)
    next = (
      <Next testID="bot-task-terminal" onPress={openTerminal}>
        Open terminal
      </Next>
    );

  return (
    <View testID={`bot-task-page-${task.id}`} className="gap-5">
      <View className="gap-1.5">
        <Text accessibilityRole="header" className={`px-1 text-title-lg text-fg ${heavy}`}>
          {page.title}
        </Text>
        {page.about !== "" && <HomeText>{page.about}</HomeText>}
        {details?.offline !== undefined && <HomeText>{details.offline}</HomeText>}
      </View>
      {next}
      {page.checks.length > 0 && <Checks checks={page.checks} checked={page.checked} />}
      {task.attachments && (
        <HomeSection label="Files" aside="Only you">
          <LocalTaskFiles files={task.attachments} target={target} live={!offline} botId={bot.id} />
        </HomeSection>
      )}
      {page.result && <Result result={page.result} offline={offline} place={place} />}
      {(page.moments.length > 0 || task.conversationId !== undefined) && (
        <HomeSection label="What happened">
          {task.conversationId !== undefined && (
            <TellAboutTask botName={bot.name} offline={offline} said={said} />
          )}
          <View className="px-1">
            {page.moments.map((moment, index) => (
              <Moment
                key={moment.key}
                moment={moment}
                bot={bot}
                last={index === page.moments.length - 1}
              >
                {place.cards.map(
                  (card) =>
                    card.kind === "answers" &&
                    card.key === `${task.id}:answers:${moment.answersOf}` && (
                      <DelegatedAnswers
                        key={card.key}
                        answers={card.view}
                        botName={bot.name}
                        onCorrect={(answer) => place.onCorrect(card, answer)}
                      />
                    ),
                )}
              </Moment>
            ))}
          </View>
        </HomeSection>
      )}
      {details && !offline && (
        <SettingsGroup onSheet>
          {details.canEdit && (
            <SettingsRow
              testID="bot-task-edit"
              accessibilityRole="button"
              label={"Edit\u2026"}
              onPress={() => setEditing(true)}
            />
          )}
          <SettingsRow
            testID="bot-task-cancel"
            accessibilityRole="button"
            label={"Cancel Task\u2026"}
            destructive
            onPress={cancel}
          />
        </SettingsGroup>
      )}
      {notCanceled && (
        <HomeProblem>
          {`${computer} did not confirm it. Check the connection and cancel again.`}
        </HomeProblem>
      )}
    </View>
  );
}

/** The message field of the Task: only the owner and the Bot read what is written here. */
function TellAboutTask({
  botName,
  offline,
  said: { content, send, stop },
}: {
  readonly botName: string;
  readonly offline: boolean;
  readonly said: OwnerConversation;
}) {
  const [draft, setDraft] = useState("");
  const turn = content?.activeTurn;
  const words = draft.trim();
  return (
    <View className="mb-4 gap-2">
      <View className="rounded-panel bg-fill-faint py-1">
        <ChatField
          value={draft}
          onChangeText={setDraft}
          placeholder={`Message ${botName} about this Task`}
          canSend={words !== "" && !offline && !send.isPending}
          onSend={() =>
            send.mutate(
              { text: words },
              { onSuccess: () => setDraft((now) => (now.trim() === words ? "" : now)) },
            )
          }
          onStop={turn && !offline && words === "" ? () => stop.mutate(turn.turnId) : undefined}
        />
      </View>
      {send.isError && <HomeProblem>{`${botName} did not get it. Send it again.`}</HomeProblem>}
      {turn && (
        <Text accessibilityLiveRegion="polite" className="px-1 text-label text-fg-muted">
          {`${botName} is looking at it\u2026`}
        </Text>
      )}
    </View>
  );
}

function Next({
  testID,
  onPress,
  children,
}: {
  readonly testID: string;
  readonly onPress: () => void;
  readonly children: string;
}) {
  return (
    <Button full variant="secondary" testID={testID} onPress={onPress}>
      {children}
    </Button>
  );
}

function Checks({
  checks,
  checked,
}: {
  readonly checks: readonly { readonly text: string; readonly met: boolean }[];
  readonly checked: string | undefined;
}) {
  const colors = useThemeColors();
  return (
    <HomeSection label="Done when" aside={checked}>
      <View className="gap-2.5 px-1">
        {checks.map(({ text, met }) => (
          <View
            key={text}
            accessible
            accessibilityLabel={`${text}. ${met ? "Met" : "Not met"}`}
            className="flex-row gap-3"
          >
            <View className="h-[22px] w-5 items-center justify-center">
              {met ? (
                <Icon accessible={false} name="checkmark" size={18} color={colors.statusDone} />
              ) : (
                <View className="size-[14px] rounded-full border-[1.5px] border-line-control" />
              )}
            </View>
            <Text className="min-w-0 flex-1 text-title text-fg">{text}</Text>
          </View>
        ))}
      </View>
    </HomeSection>
  );
}

/** What it left behind, while there is something to open. */
function Result({
  result,
  offline,
  place: { onOpenChanges, onOpenPreview },
}: {
  readonly result: LocalTaskResultRow;
  readonly offline: boolean;
  readonly place: LocalTaskPlace;
}) {
  const changes = resultChanges(result);
  const { attemptId, captured, preview } = result;
  if (!changes && (!preview || offline)) return null;
  return (
    <SettingsGroup onSheet>
      {changes && captured && (
        <SettingsRow
          testID="bot-result-changes"
          accessibilityRole="button"
          label={
            captured.totalFiles === 1 ? "1 file changed" : `${captured.totalFiles} files changed`
          }
          value={
            <Text className="tabular-nums">
              <Text className="text-fg-diff-added">{`+${captured.addedLines} `}</Text>
              <Text className="text-fg-diff-removed">{`\u2212${captured.removedLines}`}</Text>
            </Text>
          }
          chevron
          onPress={() => onOpenChanges(changes)}
        />
      )}
      {preview && !offline && (
        <SettingsRow
          testID="bot-result-preview"
          accessibilityRole="button"
          label={preview.asleep ? "Wake and open the preview" : "Open the preview"}
          chevron
          onPress={() => onOpenPreview({ attemptId, preview })}
        />
      )}
    </SettingsGroup>
  );
}

function Moment({
  moment: { by, key, said, sign, text, when, wrote },
  bot,
  last,
  children,
}: {
  readonly moment: TaskMoment;
  readonly bot: BotSummary;
  readonly last: boolean;
  readonly children: ReactNode;
}) {
  const colors = useThemeColors();
  const { strong } = useChatLook();
  let mark: ReactNode;
  if (by === "bot") mark = <BotAvatar seed={bot.avatar.seed} tone={bot.avatar.tone} size="sm" />;
  else if (by === "you")
    mark = <Icon accessible={false} name="person-outline" size={18} color={colors.fgMuted} />;
  else mark = <AgentMark agent={by} />;
  return (
    <View className="flex-row gap-3">
      <View accessible={false} className="w-6 items-center">
        <View className="h-6 items-center justify-center">{mark}</View>
        {!last && <View className="my-1 w-px flex-1 bg-line" />}
      </View>
      <View className={`min-w-0 flex-1 gap-1 pt-px ${last ? "" : "pb-4"}`}>
        <View className="flex-row items-center gap-3">
          <Text
            className={`min-w-0 flex-1 text-title ${key === "now" ? `text-fg ${strong}` : "text-fg-muted"}`}
          >
            {text}
          </Text>
          {when !== undefined && <Text className="text-label text-fg-subtle">{when}</Text>}
          {sign && <StateMark state={sign} />}
        </View>
        {wrote !== undefined && <BotReplyBubble text={wrote} />}
        {/* Words of a person, an agent or a program: plain text, never Markdown. */}
        {said !== undefined && (
          <Text numberOfLines={6} className="text-body text-fg-muted">
            {said}
          </Text>
        )}
        {children}
      </View>
    </View>
  );
}
