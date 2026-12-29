// Tasks and Settings of a Bot over its chat (IOSBotChat board, decision 0225): which page is open, and the way out of it.
import { ANSWERING_TITLE } from "@sigo/bots/contract";
import { useRef, useState } from "react";

import { useSheet, type SheetController } from "../ui/index.ts";

export type BotHomePage =
  | "tasks"
  | "task"
  | "settings"
  | "model"
  | "asks"
  | "limits"
  | "chatApps"
  | "routines"
  | "knowledge"
  | "rules"
  | "memory"
  | "outside";

export type BotHomeView =
  | { readonly page: Exclude<BotHomePage, "task"> }
  | { readonly page: "task"; readonly taskId: string };

export const BOT_HOME_TITLES: Readonly<Record<BotHomePage, string>> = {
  tasks: "Tasks",
  task: "Task",
  settings: "Settings",
  model: "Model",
  asks: ANSWERING_TITLE,
  limits: "What Sigo makes sure of",
  chatApps: "Chat apps",
  routines: "Routines",
  knowledge: "Knowledge",
  rules: "Rules",
  memory: "Memory",
  outside: "Outside conversations",
};

/** The page that a page was opened from. `Tasks` and `Settings` have none. */
export const BOT_HOME_PARENTS: Readonly<
  Partial<Record<BotHomePage, "tasks" | "settings" | "asks" | "knowledge">>
> = {
  task: "tasks",
  model: "settings",
  asks: "settings",
  limits: "asks",
  chatApps: "settings",
  routines: "settings",
  knowledge: "settings",
  rules: "knowledge",
  memory: "knowledge",
  outside: "knowledge",
};

export interface BotHomeController {
  readonly view: BotHomeView;
  /** The column of an iPad. */
  readonly columnOpen: boolean;
  readonly sheet: SheetController<void>;
  readonly open: (view: BotHomeView) => void;
  readonly show: (view: BotHomeView) => void;
  /** `then` runs once the sheet is gone, so what it opens is not behind it. An iPad keeps its column. */
  readonly leave: (then?: () => void) => void;
  readonly close: () => void;
}

export function useBotHome(tablet: boolean): BotHomeController {
  const sheet = useSheet();
  const [view, setView] = useState<BotHomeView>({ page: "tasks" });
  const [columnOpen, setColumnOpen] = useState(false);
  const after = useRef<() => void>(undefined);

  async function present() {
    await sheet.present();
    const then = after.current;
    after.current = undefined;
    then?.();
  }

  return {
    view,
    columnOpen,
    sheet,
    show: setView,
    open(next) {
      setView(next);
      if (tablet) setColumnOpen(true);
      else void present();
    },
    leave(then) {
      if (tablet) return then?.();
      after.current = then;
      sheet.cancel();
    },
    close() {
      if (tablet) setColumnOpen(false);
      else sheet.cancel();
    },
  };
}
