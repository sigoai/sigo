// Tasks, About and Settings of a Bot (IOSBotChat board, decision 0255), behind `⋯`: one sheet. The pages behind
// their rows open in place, each with a way back.
import type {
  BotAutonomyLevel,
  BotDocument,
  BotDocumentKind,
  BotGuardrailRule,
  LocalTask,
  LocalTaskHome,
  OutsideConversation,
} from "@sigo/bots/contract";
import type { BotActionTarget, UnreadTasks } from "@sigo/bots/headless";
import { botComputerName } from "@sigo/model-access/headless";
import type { RoutineSummary } from "@sigo/routines/contract";
import type { TerminalReference } from "@sigo/terminals/contract";
import type { ReactNode } from "react";
import { View } from "react-native";

import { BOT_HOME_TABS } from "../storage/preferences-storage.ts";
import { Segmented, Sheet, SheetHeader } from "../ui/index.ts";
import { BotAnsweringPage, BotLimitsPage } from "./bot-answering-page.tsx";
import { BotDocumentPage } from "./bot-document-page.tsx";
import { BotHomeAbout, LiveBotAbout } from "./bot-home-about.tsx";
import { HomeScroll, HomeText } from "./bot-home-parts.tsx";
import { BotHomeSettings, type BotHomeSettingsProps } from "./bot-home-settings.tsx";
import { BotSkillPage, BotSkillsPage } from "./bot-home-skills.tsx";
import { BotHomeTasks } from "./bot-home-tasks.tsx";
import { BotModelSection } from "./bot-model-section.tsx";
import { BotOutsideList, LiveOutsideList } from "./bot-outside-list.tsx";
import { BotRoutineList } from "./bot-routine-list.tsx";
import { ChatAppsPage } from "./chat-apps-page.tsx";
import { LocalTaskView, type LocalTaskPlace } from "./local-task-view.tsx";
import { SheetNoticeBar } from "./sheet-notice-bar.tsx";
import { useBotDocuments } from "./use-bot-documents.ts";
import {
  BOT_HOME_PARENTS,
  BOT_HOME_TITLES,
  botHomeTab,
  type BotHomeController,
  type BotHomeView,
} from "./use-bot-home.ts";

const TABS = BOT_HOME_TABS.map((value) => ({ value, label: BOT_HOME_TITLES[value] }));

export interface BotHomeProps extends Omit<BotHomeSettingsProps, "onOpen"> {
  readonly home: BotHomeController;
  readonly now: number;
  readonly documents: readonly BotDocument[];
  /** What other people asked the Bot in a chat app. */
  readonly outsideConversations: readonly OutsideConversation[];
  /** Undefined until they are read. */
  readonly tasks: readonly LocalTask[] | undefined;
  readonly taskHome: LocalTaskHome;
  readonly unread: UnreadTasks | undefined;
  readonly taskPlace: LocalTaskPlace;
  /** The computer of the Bot, to read its skills, its Routines and what people asked in chat apps. */
  readonly outsideTarget: BotActionTarget | undefined;
  readonly onOpenRoutine: (routine: RoutineSummary) => void;
  readonly onOpenOutside: (id: string) => void;
  readonly onWrite: () => void;
  readonly onSaveDocument: (kind: BotDocumentKind, content: string) => Promise<void>;
  readonly onChangeLevel: (level: BotAutonomyLevel) => Promise<void>;
  readonly onChangeGuardrails: (guardrails: BotGuardrailRule[]) => Promise<void>;
  readonly onOpenTerminal: (reference: TerminalReference, title?: string) => void;
}

export function BotHome(props: BotHomeProps) {
  const { documents, home, onSaveDocument, tasks } = props;
  const texts = useBotDocuments(documents, onSaveDocument);
  // A Task that is gone leads back to the list.
  const view: BotHomeView =
    home.view.page === "task" && !taskOf(home.view, tasks) ? { page: "tasks" } : home.view;
  const header = <HomeHeader view={view} home={home} />;
  const page = <HomePage {...props} view={view} draftOf={texts.draftOf} />;
  // Chat apps has steps of its own, and buttons that stay under them.
  const body = view.page === "chatApps" ? page : <HomeScroll key={view.page}>{page}</HomeScroll>;
  const notice = texts.notice && (
    <SheetNoticeBar
      testID="bot-doc-notice"
      text={texts.notice.text}
      action={texts.notice.action && { ...texts.notice.action, testID: "bot-doc-notice-action" }}
    />
  );

  return (
    <Sheet controller={home.sheet} size="two-detent" testID="bot-home-sheet">
      <View testID="bot-home" className="flex-1">
        {header}
        {body}
        {notice}
      </View>
    </Sheet>
  );
}

function taskOf(view: BotHomeView, tasks: readonly LocalTask[] | undefined) {
  return view.page === "task" ? tasks?.find(({ id }) => id === view.taskId) : undefined;
}

function HomeHeader({
  view: { page },
  home,
}: {
  readonly view: BotHomeView;
  readonly home: BotHomeController;
}) {
  const parent = BOT_HOME_PARENTS[page];
  const close = { label: "Close", onPress: home.close, testID: "bot-home-close" };
  if (parent)
    return (
      <SheetHeader
        title={BOT_HOME_TITLES[page]}
        titleTestID="bot-home-title"
        onBack={() => home.show({ page: parent })}
        rightIcon={{ ...close, icon: "close" }}
      />
    );
  return (
    <SheetHeader
      title={BOT_HOME_TITLES[page]}
      titleView={
        <Segmented
          className="w-[264px]"
          options={TABS}
          value={botHomeTab(page)}
          onChange={(next) => home.show({ page: next })}
          accessibilityRole="tab"
          testID="bot-home-tab"
        />
      }
      cancel={close}
    />
  );
}

function HomePage({
  view,
  draftOf,
  ...props
}: BotHomeProps & {
  readonly view: BotHomeView;
  readonly draftOf: ReturnType<typeof useBotDocuments>["draftOf"];
}): ReactNode {
  const { bot, documents, home, modelReadiness, outsideTarget, place, tasks } = props;
  const online = place.online && !props.taskPlace.offline;
  const reach = outsideTarget && { target: outsideTarget, botId: bot.id, online };
  switch (view.page) {
    case "tasks":
      return (
        <BotHomeTasks
          botName={bot.name}
          home={props.taskHome}
          unread={props.unread}
          onOpen={(taskId) => home.show({ page: "task", taskId })}
          onWrite={props.onWrite}
        />
      );
    case "task": {
      const task = taskOf(view, tasks);
      return (
        task && (
          <LocalTaskView
            key={task.id}
            bot={bot}
            task={task}
            now={props.now}
            place={props.taskPlace}
          />
        )
      );
    }
    case "about": {
      const about = { bot, documents, onOpen: home.show };
      return outsideTarget ? (
        <LiveBotAbout {...about} target={outsideTarget} online={online} />
      ) : (
        <BotHomeAbout {...about} />
      );
    }
    case "skills":
      return reach ? (
        <BotSkillsPage {...reach} onOpen={(slug) => home.show({ page: "skill", slug })} />
      ) : (
        <HomeText>Computer offline</HomeText>
      );
    case "skill":
      return reach ? (
        <BotSkillPage key={view.slug} {...reach} slug={view.slug} />
      ) : (
        <HomeText>Computer offline</HomeText>
      );
    case "settings":
      return <BotHomeSettings {...props} onOpen={home.show} />;
    case "routines":
      return props.outsideTarget ? (
        <BotRoutineList
          target={props.outsideTarget}
          bot={bot}
          online={online}
          now={props.now}
          onOpen={props.onOpenRoutine}
          onWrite={props.onWrite}
        />
      ) : (
        <HomeText>Computer offline</HomeText>
      );
    case "model":
      return (
        <BotModelSection
          service={place.service}
          environmentId={place.environmentId}
          botId={bot.id}
          botName={bot.name}
          computerLabel={botComputerName(bot.runtime)}
          modelReadiness={modelReadiness}
          onOpenTerminal={props.onOpenTerminal}
        />
      );
    case "asks":
      return (
        <BotAnsweringPage
          botName={bot.name}
          level={bot.autonomyLevel}
          guardrails={bot.guardrails}
          onChangeLevel={props.onChangeLevel}
          onChangeGuardrails={props.onChangeGuardrails}
          onOpenLimits={() => home.show({ page: "limits" })}
        />
      );
    case "limits":
      return <BotLimitsPage botName={bot.name} />;
    case "chatApps":
      return (
        <ChatAppsPage
          place={place}
          bot={bot}
          outsideConversations={props.outsideConversations.length}
          onOpenOutside={() => home.show({ page: "outside" })}
          onTryAgain={props.onTryAgain}
          onOpenModel={() => home.show({ page: "model" })}
        />
      );
    case "outside": {
      const list = {
        botName: bot.name,
        conversations: props.outsideConversations,
        offline: props.taskPlace.offline,
        now: props.now,
        onOpen: props.onOpenOutside,
      };
      return props.outsideTarget ? (
        <LiveOutsideList {...list} target={props.outsideTarget} botId={bot.id} />
      ) : (
        <BotOutsideList {...list} />
      );
    }
    case "rules":
    case "memory": {
      const kind = view.page === "rules" ? "soul" : "memory";
      return <BotDocumentPage key={kind} botName={bot.name} kind={kind} draft={draftOf(kind)} />;
    }
  }
}
