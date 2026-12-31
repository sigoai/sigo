// Tasks, About and Settings of a Bot over its chat (IOSBotChat board, decision 0255): which page is open, and the way out of it.
import { ANSWERING_TITLE } from "@sigo/bots/contract";
import { useStore } from "@sigo/state/react";
import { useRef, useState } from "react";

import { botHomeTabStore, type BotHomeTab } from "../storage/preferences-storage.ts";
import { useSheet, type SheetController } from "../ui/index.ts";

export type BotHomePage =
  | BotHomeTab
  | "task"
  | "model"
  | "asks"
  | "limits"
  | "chatApps"
  | "routines"
  | "rules"
  | "memory"
  | "skills"
  | "skill"
  | "outside";

export type BotHomeView =
  | { readonly page: Exclude<BotHomePage, "task" | "skill"> }
  | { readonly page: "task"; readonly taskId: string }
  | { readonly page: "skill"; readonly slug: string };

export const BOT_HOME_TITLES: Readonly<Record<BotHomePage, string>> = {
  tasks: "Tasks",
  task: "Task",
  about: "About",
  settings: "Settings",
  model: "Model",
  asks: ANSWERING_TITLE,
  limits: "What Sigo makes sure of",
  chatApps: "Chat apps",
  routines: "Routines",
  rules: "Rules",
  memory: "Memory",
  skills: "Skills",
  skill: "Skill",
  outside: "Outside conversations",
};

/** The page that a page was opened from. The three parts have none. */
export const BOT_HOME_PARENTS: Readonly<
  Partial<Record<BotHomePage, BotHomeTab | "asks" | "skills" | "chatApps">>
> = {
  task: "tasks",
  model: "settings",
  asks: "settings",
  limits: "asks",
  chatApps: "settings",
  outside: "chatApps",
  rules: "about",
  memory: "about",
  skills: "about",
  skill: "skills",
  routines: "about",
};

/** The part that a page is in. */
export function botHomeTab(page: BotHomePage): BotHomeTab {
  if (page === "tasks" || page === "about" || page === "settings") return page;
  const parent = BOT_HOME_PARENTS[page];
  return parent ? botHomeTab(parent) : "about";
}

export interface BotHomeController {
  readonly view: BotHomeView;
  readonly sheet: SheetController<void>;
  /** Without a page, the part that was open last. */
  readonly open: (view?: BotHomeView) => void;
  readonly show: (view: BotHomeView) => void;
  /** `then` runs once the sheet is gone, so what it opens is not behind it. */
  readonly leave: (then?: () => void) => void;
  readonly close: () => void;
}

export function useBotHome(): BotHomeController {
  const sheet = useSheet();
  const [view, setView] = useState<BotHomeView>();
  const lastTab = useStore(botHomeTabStore, (tab) => tab);
  const after = useRef<() => void>(undefined);

  async function present() {
    await sheet.present();
    const then = after.current;
    after.current = undefined;
    then?.();
  }

  function show(next: BotHomeView) {
    setView(next);
    botHomeTabStore.setState(botHomeTab(next.page));
  }

  return {
    view: view ?? { page: lastTab },
    sheet,
    show,
    open(next = { page: lastTab }) {
      show(next);
      void present();
    },
    leave(then) {
      after.current = then;
      sheet.cancel();
    },
    close: sheet.cancel,
  };
}
