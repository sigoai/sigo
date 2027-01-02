import type {
  BotDecisionAnswer,
  BotDecisionCardView,
  BotPlace,
  BotSummary,
  MemoryReceipt,
} from "@sigo/bots/contract";
import type { BotActionTarget } from "@sigo/bots/headless";
import type { RoutineSummary } from "@sigo/routines/contract";
import { routineStartBlock } from "@sigo/routines/headless";
import type { ComponentProps } from "react";
import { Text, View } from "react-native";

import { backItem } from "../page-header/page-header.ts";
import { PageStack } from "../page-header/page-stack.tsx";
import { ScreenModal } from "../page-header/screen-modal.tsx";
import type { BotDraftTarget } from "../terminal-drafts.ts";
import type { BotBlock } from "./bot-chat-top.tsx";
import { BotRoutineConversation, type RoutineSelection } from "./bot-routine-conversation.tsx";
import { BotRoutineDetail } from "./bot-routine-detail.tsx";
import type { BotChatProblem } from "./use-bot-chat-handlers.ts";
import type { BotConversationActions } from "./use-bot-conversation.ts";
import type { BotHomeController } from "./use-bot-home.ts";

type RoutinePage =
  | {
      readonly kind: "detail";
      readonly routineId: string;
      readonly name: string;
      readonly from?: RoutineSelection;
    }
  | { readonly kind: "chat"; readonly selection: RoutineSelection; readonly fromDetail: boolean };
function BotRoutinePage({
  page,
  show,
  back,
  online,
  target,
  conversation,
  draftTarget,
  waitsFor,
  bot,
  computer,
  now,
  cards,
  blocked,
  onWrite,
  onModel,
  onStartFresh,
  memory,
  link,
  answering,
  onAnswer,
  problem,
}: {
  readonly page: RoutinePage;
  readonly show: (next: RoutinePage) => void;
  readonly back: () => void;
  readonly online: boolean;
  readonly target: BotActionTarget;
  readonly conversation: BotConversationActions["liveConversation"];
  readonly draftTarget: BotDraftTarget;
  readonly waitsFor: BotConversationActions["waitsFor"];
  readonly bot: BotSummary;
  readonly computer: string;
  readonly now: number;
  readonly cards: readonly BotDecisionCardView[];
  readonly blocked: "model" | "paused" | "quota" | undefined;
  readonly onWrite: (words: string) => void;
  readonly onModel: () => void;
  readonly onStartFresh: (card: BotDecisionCardView) => void;
  readonly memory: ComponentProps<typeof BotRoutineConversation>["memory"];
  readonly link: BotPlace | undefined;
  readonly answering: boolean;
  readonly onAnswer: (card: BotDecisionCardView, answer: BotDecisionAnswer) => void;
  readonly problem: string | undefined;
}) {
  const name = page.kind === "detail" ? page.name : page.selection.name;
  const common = { online, target, bot, computer, now, cards };
  return (
    <ScreenModal
      screenId="bot-routine"
      presentation="fullScreenModal"
      onDismiss={back}
      onHardwareBack={() => {
        back();
        return true;
      }}
    >
      <PageStack
        header={{
          title: name,
          titleView: (
            <View className="min-w-0 items-center">
              <Text numberOfLines={1} className="text-body font-semibold text-fg">
                {name}
              </Text>
              <Text numberOfLines={1} className="text-label text-fg-muted">
                {bot.name + " on " + computer}
              </Text>
            </View>
          ),
          left: [backItem({ title: "Back", onPress: back })],
        }}
      >
        {page.kind === "detail" ? (
          <BotRoutineDetail
            {...common}
            key={page.routineId}
            routineId={page.routineId}
            blocked={blocked}
            onOpen={(hit) => show({ kind: "chat", selection: { name, hit }, fromDetail: true })}
            onWrite={() => onWrite("Change the Routine " + name + " to ")}
            onModel={onModel}
          />
        ) : (
          <BotRoutineConversation
            {...common}
            {...page.selection}
            key={page.selection.hit.conversationId}
            conversation={conversation}
            // A paused Bot, or one without a model, keeps the message until it can answer.
            blocked={(blocked === "quota" && routineStartBlock(bot.name, blocked, [])) || undefined}
            answering={answering}
            onAnswer={onAnswer}
            problem={problem}
            draftTarget={draftTarget}
            waitsFor={waitsFor}
            onChangeModel={onModel}
            onStartFresh={onStartFresh}
            memory={memory}
            link={
              link?.decision ===
              `routine:${page.selection.hit.routineId}:${page.selection.hit.turnId}`
                ? link
                : undefined
            }
            onShow={() =>
              show({
                kind: "detail",
                routineId: page.selection.hit.routineId,
                name,
                from: page.selection,
              })
            }
          />
        )}
      </PageStack>
    </ScreenModal>
  );
}

export interface RoutineView {
  readonly page?: RoutinePage | undefined;
  readonly taken?: string | undefined;
}
export function useBotRoutinePages({
  view,
  setView,
  conv,
  draftTarget,
  decision,
  home,
  live,
  environmentName,
  now,
  block,
  write,
  answerCard,
  undoMemory,
  onStartFresh,
  link,
  problem,
}: {
  readonly view: RoutineView;
  readonly setView: (view: RoutineView) => void;
  readonly conv: BotConversationActions;
  readonly draftTarget: BotDraftTarget;
  readonly decision: string | undefined;
  readonly home: BotHomeController;
  readonly live: boolean;
  readonly environmentName: string;
  readonly now: number;
  readonly block: BotBlock | undefined;
  readonly write: (words?: string) => void;
  readonly answerCard: (card: BotDecisionCardView, answer: BotDecisionAnswer) => Promise<void>;
  readonly undoMemory: (receipt: MemoryReceipt) => Promise<void>;
  readonly onStartFresh: (card: BotDecisionCardView) => void;
  /** A place in the conversation of a Routine that a link leads to. */
  readonly link: BotPlace | undefined;
  readonly problem: BotChatProblem | null;
}) {
  const { taken, page: routine } = view;
  const { state } = conv;
  const { botId } = draftTarget;
  const { bot, decisionCards } = state;
  function showRoutine(page: RoutinePage | undefined) {
    setView({ taken, page });
  }
  const reports = conv.routineReports?.filter(({ hit }) => hit.botId === botId) ?? [];
  const linkedCard = decisionCards.find((c) => c.id === decision && c.botId === botId);
  const selected = reports.find(
    ({ hit }) =>
      decision === "routine:" + hit.routineId + ":" + hit.turnId ||
      hit.conversationId === linkedCard?.conversationId,
  );
  if (taken !== decision && (!decision || selected)) {
    setView({
      taken: decision,
      page: selected ? { kind: "chat", selection: selected, fromDetail: false } : routine,
    });
  }
  function backFromRoutine() {
    if (routine?.kind === "chat" && routine.fromDetail) {
      showRoutine({
        kind: "detail",
        name: routine.selection.name,
        routineId: routine.selection.hit.routineId,
      });
    } else if (routine?.kind === "detail" && routine.from) {
      showRoutine({ kind: "chat", selection: routine.from, fromDetail: false });
    } else {
      showRoutine(undefined);
      if (routine?.kind === "detail") home.open({ page: "routines" });
    }
  }

  return {
    reports,
    hasReports: reports.some(({ hit }) => hit.state.kind === "reported"),
    linked: selected || decision?.startsWith("routine:"),
    openReport: (selection: RoutineSelection) =>
      showRoutine({ kind: "chat", selection, fromDetail: false }),
    openDetail: (row: RoutineSummary) =>
      home.leave(() => showRoutine({ kind: "detail", routineId: row.id, name: row.name })),
    page: bot && routine && (
      <BotRoutinePage
        page={routine}
        show={showRoutine}
        back={backFromRoutine}
        online={live}
        target={conv.target}
        draftTarget={draftTarget}
        waitsFor={conv.waitsFor}
        conversation={conv.liveConversation}
        bot={bot}
        computer={environmentName}
        now={now}
        cards={decisionCards}
        blocked={
          block === "quota" || block === "paused"
            ? block
            : state.modelReadiness && state.modelReadiness.state !== "ready"
              ? "model"
              : undefined
        }
        onWrite={(words) => {
          showRoutine(undefined);
          write(words);
        }}
        onModel={() => {
          showRoutine(undefined);
          home.open({ page: "model" });
        }}
        onStartFresh={(card) => {
          showRoutine(undefined);
          onStartFresh(card);
        }}
        link={link}
        memory={{
          documents: state.documents,
          onOpen: () => {
            showRoutine(undefined);
            home.open({ page: "memory" });
          },
          onUndo: live ? (receipt) => void undoMemory(receipt) : undefined,
        }}
        answering={conv.answeringCardId !== null}
        onAnswer={(card, answer) => void answerCard(card, answer)}
        problem={problem?.text}
      />
    ),
  };
}
