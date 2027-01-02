import type { BotConversationStore } from "@sigo/bots/client";
import type {
  BotAutonomyLevel,
  BotModelReadiness,
  CoreTerminalRef,
  LocalTaskHome,
  OutsideConversation,
} from "@sigo/bots/contract";
import { unreadTasks, type OutsideWindow, type ReviewChangesRef } from "@sigo/bots/headless";
import { botComputerName } from "@sigo/model-access/headless";
import { use, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../../ui/index.ts";
import { ConnectorsSection } from "../connectors/connectors-section.tsx";
import type { RoutineContext } from "../routines/routine-detail.tsx";
import { RoutinesPage } from "../routines/triggers-and-automations-section.tsx";
import { BotSkillsSection } from "../skills/bot-skills-section.tsx";
import { SkillDetailView } from "../skills/skill-detail-view.tsx";
import { SkillImportView } from "../skills/skill-import-form.tsx";
import { BotAboutPage, type BotAboutPageProps } from "./bot-about-view.tsx";
import { BotAsksPage, BotLimitsPage } from "./bot-answering-settings.tsx";
import { BotDocumentView } from "./bot-document-view.tsx";
import { OpenBotHomeTabContext } from "./bot-home-card.tsx";
import { LocalTasksView } from "./bot-home-tasks.tsx";
import { botHomeParent, botHomeTab, type BotHomeView } from "./bot-home-view.ts";
import type { SaveBotDocumentFn } from "./bot-materials-import.ts";
import { BotModelDialog, BotModelPage } from "./bot-model-settings.tsx";
import { OutsidePages } from "./bot-outside-conversation.tsx";
import { RevealConversationContext } from "./bot-page-layout.tsx";
import { BotSettingsPage, type BotSettingsPageProps } from "./bot-settings-view.tsx";
import type { BotLocalTasks } from "./bots-api.ts";
import { ChatAppsPage } from "./chat-apps-section.tsx";
import { LocalTaskChangesDialog } from "./local-task-card.tsx";
import { LocalTaskView } from "./local-task-view.tsx";
import type { ShownTaskWork } from "./task-work-peek.tsx";
import { useBotModel } from "./use-bot-model.ts";
import type { FindLinkedMessage } from "./use-bot-page-links.ts";
import type { useLivePreview } from "./use-live-preview.ts";

/** A page that opens takes the keyboard from what it replaced: to the way back, or to its tab. */
function useViewFocus(view: BotHomeView) {
  const ref = useRef<HTMLDivElement>(null);
  const shown = useRef(view);
  useLayoutEffect(() => {
    if (shown.current === view) return;
    shown.current = view;
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    ref.current
      ?.querySelector<HTMLElement>(
        botHomeParent(view)
          ? '[data-slot="bot-home-card-bar"] button'
          : '[role="tab"][aria-selected="true"]',
      )
      ?.focus();
  }, [view]);
  return ref;
}

/** What the panel needs of the Local Tasks of a Bot. */
export type BotHomeLocalTasks = Pick<
  BotLocalTasks,
  "tasks" | "cards" | "answer" | "failed" | "retry" | "target" | "place"
>;

export interface BotHomePanelProps
  extends
    Omit<BotSettingsPageProps, "model" | "target" | "onDelete" | "onOpen">,
    Omit<BotAboutPageProps, "onOpen"> {
  /** What other people asked the Bot in a chat app. Undefined while that is not known. */
  readonly outsideConversations?: readonly OutsideConversation[] | undefined;
  readonly routineContext?: RoutineContext;
  /** The page `Conversations`. The Bot's page owns which conversation is open, so it draws the list. */
  readonly conversations: ReactNode;
  readonly tasks: BotHomeLocalTasks;
  readonly taskHome: LocalTaskHome;
  readonly livePreview: Pick<ReturnType<typeof useLivePreview>, "busyAttemptId" | "open">;
  /** Model readiness pushed on the Bot stream (ADR-0057). */
  readonly modelReadiness: BotModelReadiness | undefined;
  /** The conversation state of the Bot's page. A conversation that opens in the panel shows through it. */
  readonly conversation: BotConversationStore;
  /** The message in the conversation of a Task that a link leads to. */
  readonly linkedIn?: ((taskId: string) => FindLinkedMessage | undefined) | undefined;
  /** What this device keeps of the Outside conversations, for when the computer is away. */
  readonly savedOutside?: readonly OutsideWindow[] | undefined;
  readonly savingDocument: boolean;
  readonly updatingPolicy: boolean;
  readonly view: BotHomeView;
  readonly onViewChange: (view: BotHomeView) => void;
  /** Gives the keyboard to the message field, which takes the draft when it is empty. */
  readonly onWrite: (draft?: string) => void;
  readonly onOpenTask: (taskId: string) => void;
  /** Shows what a Task asks, in the conversation. */
  readonly onShowTask: (taskId: string) => void;
  readonly onOpenTerminal: (terminal: CoreTerminalRef) => void;
  /** Shows what the agent of a Task did, over the page. */
  readonly onOpenWork: (work: ShownTaskWork) => void;
  readonly onTryAgain: () => void;
  readonly onSaveDocument: SaveBotDocumentFn;
  readonly onUpdateAutonomy: (level: BotAutonomyLevel) => void;
  /** Deletes the Bot. The panel has asked. */
  readonly onDelete: () => void;
}

/**
 * What stands beside the conversation of a Bot (DeskBotMaterials board, decisions 0203, 0238 and 0255):
 * `Conversations`, `Tasks`, `About` or `Settings`, and the pages behind their rows, each with a way back. The page around it owns the card, its width and
 * whether it is open.
 */
export function BotHomePanel(props: BotHomePanelProps) {
  const { bot, deletingBot, environmentId, modelReadiness, onDelete, tasks, view } = props;
  const [askingDelete, setAskingDelete] = useState(false);
  const [changes, setChanges] = useState<ReviewChangesRef>();
  const ref = useViewFocus(view);
  const model = useBotModel({ environmentId, botId: bot.id, modelReadiness });

  return (
    <div ref={ref} data-slot="bot-home-panel" className="flex min-h-0 flex-1 flex-col">
      <OpenBotHomeTabContext value={(page) => props.onViewChange({ page })}>
        <BotHomePageOf
          {...props}
          model={model}
          onOpenChanges={setChanges}
          onDelete={() => setAskingDelete(true)}
        />
      </OpenBotHomeTabContext>

      <BotModelDialog
        environmentId={environmentId}
        botId={bot.id}
        botName={bot.name}
        computerLabel={botComputerName(bot.runtime)}
        model={model}
      />
      <LocalTaskChangesDialog
        target={tasks.target}
        changes={changes}
        onClose={() => setChanges(undefined)}
      />
      <AlertDialog open={askingDelete} onOpenChange={setAskingDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {bot.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Its Tasks are assigned to you. Work in progress continues. This removes {bot.name}{" "}
              with its conversation, its rules and what it has learned. It cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deletingBot}
              onClick={() => {
                setAskingDelete(false);
                onDelete();
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** The page that `view` names. */
function BotHomePageOf({
  model,
  onOpenChanges,
  ...props
}: BotHomePanelProps &
  Pick<BotSettingsPageProps, "model"> & {
    readonly onOpenChanges: (changes: ReviewChangesRef) => void;
  }): ReactNode {
  const { bot, canReadLive, documents, environmentId, offlineComputer, tasks, view } = props;
  const revealConversation = use(RevealConversationContext);
  const open = props.onViewChange;
  const parent = botHomeParent(view) ?? botHomeTab(view);
  const onBack = () => open({ page: parent });
  const offline = !tasks.place.live;
  const settingsPage = () => (
    <BotSettingsPage {...props} target={tasks.target} model={model} onOpen={open} />
  );
  const aboutPage = () => <BotAboutPage {...props} onOpen={open} />;
  const write = (draft?: string) => {
    revealConversation();
    props.onWrite(draft);
  };

  const tasksPage = () => (
    <LocalTasksView
      botName={bot.name}
      home={props.taskHome}
      unread={unreadTasks(tasks, offline, tasks.place.computer)}
      reading={!tasks.failed && !offline}
      onOpen={props.onOpenTask}
      onWrite={() => write()}
    />
  );

  switch (view.page) {
    case "conversations":
      return props.conversations;
    case "tasks":
      return tasksPage();
    case "task": {
      const task = tasks.tasks?.find(({ id }) => id === view.taskId);
      // It is not known here: the list says why, or what there is instead.
      if (!task) return tasksPage();
      return (
        <LocalTaskView
          key={task.id}
          target={tasks.target}
          bot={bot}
          task={task}
          conversation={props.conversation}
          message={props.linkedIn?.(task.id)}
          answers={tasks.cards.filter(
            (card) => card.task.id === task.id && card.kind === "answers",
          )}
          onCorrect={tasks.answer}
          computerName={tasks.place.computer}
          offline={offline}
          waitsFor={tasks.place.waitsFor}
          livePreview={props.livePreview}
          onBack={onBack}
          onTell={write}
          onShowInChat={() => {
            revealConversation();
            props.onShowTask(task.id);
          }}
          onOpenTerminal={props.onOpenTerminal}
          onOpenWork={(work) => props.onOpenWork({ ...work, title: task.title })}
          onOpenChanges={onOpenChanges}
        />
      );
    }
    case "about":
      return aboutPage();
    case "settings":
      return settingsPage();
    case "model":
      return (
        <BotModelPage model={model} computerLabel={botComputerName(bot.runtime)} onBack={onBack} />
      );
    case "asks":
      return (
        <BotAsksPage
          botName={bot.name}
          level={bot.autonomyLevel}
          guardrails={bot.guardrails}
          disabled={props.updatingPolicy}
          onChange={props.onUpdateAutonomy}
          onOpenLimits={() => open({ page: "limits" })}
          onBack={onBack}
        />
      );
    case "limits":
      return <BotLimitsPage botName={bot.name} onBack={onBack} />;
    case "connectors":
      // Its computer sleeps or is still being reached, and reading them would wake it.
      if (!canReadLive && offlineComputer === undefined) return settingsPage();
      return (
        <ConnectorsSection
          environmentId={environmentId}
          bot={bot}
          offlineComputer={offlineComputer}
          onTryAgain={props.onTryAgain}
          request={view.request}
          onRequestDone={() => open({ page: "connectors" })}
          onBack={onBack}
        />
      );
    case "chatApps":
      if (!canReadLive && offlineComputer === undefined) return settingsPage();
      return (
        <ChatAppsPage
          environmentKey={tasks.target.environmentKey}
          rpc={tasks.target.rpc}
          bot={bot}
          computerName={props.computerName}
          offline={offlineComputer !== undefined}
          onTryAgain={props.onTryAgain}
          outsideConversations={props.outsideConversations?.length}
          onOpenOutside={() => open({ page: "outsideList" })}
          onOpenModel={() => open({ page: "model" })}
          onBack={onBack}
        />
      );
    case "routines":
      return (
        <RoutinesPage
          {...props.routineContext}
          online={canReadLive}
          key={view.routineId}
          initialId={view.routineId}
          computer={props.computerName}
          blocked={
            bot.status === "paused"
              ? "paused"
              : bot.status === "quota_exhausted"
                ? "quota"
                : model.readiness && model.readiness.state !== "ready"
                  ? "model"
                  : undefined
          }
          onModels={() => open({ page: "model" })}
          onConversation={(selection) => {
            props.routineContext?.onConversation?.(selection);
            revealConversation();
          }}
          environmentId={environmentId}
          botId={bot.id}
          botName={bot.name}
          onBack={onBack}
        />
      );
    case "rules":
    case "memory": {
      const kind = view.page === "rules" ? "soul" : "memory";
      const doc = documents.find((item) => item.kind === kind);
      if (!doc) return aboutPage();
      return (
        <BotDocumentView
          key={kind}
          bot={{ environmentId, botId: bot.id }}
          botName={bot.name}
          doc={doc}
          saving={props.savingDocument}
          onSaveDocument={props.onSaveDocument}
          onBack={onBack}
        />
      );
    }
    case "skills":
      return (
        <BotSkillsSection
          environmentId={environmentId}
          botId={bot.id}
          botName={bot.name}
          onOpenSkill={(slug) => open({ page: "skill", slug })}
          onImportSkill={() => open({ page: "importSkill" })}
          onBack={onBack}
        />
      );
    case "skill":
      return (
        <SkillDetailView
          key={view.slug}
          environmentId={environmentId}
          botId={bot.id}
          botName={bot.name}
          slug={view.slug}
          onBack={onBack}
          onOpenSkill={(slug) => open({ page: "skill", slug })}
        />
      );
    case "importSkill":
      return (
        <SkillImportView
          environmentId={environmentId}
          botId={bot.id}
          onBack={onBack}
          onImported={(slug) => open({ page: "skill", slug })}
        />
      );
    case "outsideList":
    case "outside":
      return (
        <OutsidePages
          bot={bot}
          target={tasks.target}
          conversation={props.conversation}
          initial={props.outsideConversations}
          saved={props.savedOutside}
          offline={offline}
          computerName={props.computerName}
          id={view.page === "outside" ? view.id : undefined}
          onOpen={open}
        />
      );
  }
}
