// Tasks and Settings of a Bot over its chat (IOSBotChat board, decision 0225): which page is open, and the way out of it.
import { ANSWERING_TITLE } from "@sigo/bots/contract";
import { useRef, useState } from "react";

import { useSheet, type SheetController } from "../ui/index.ts";

export type BotHomePage =
  | "tasks"
  | "task"
  | "settings"
  | "model"
  | "thinking"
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
  thinking: "Thinking",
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
  Partial<Record<BotHomePage, "tasks" | "settings" | "model" | "asks" | "knowledge">>
> = {
  task: "tasks",
  model: "settings",
  thinking: "model",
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
  readonly sheet: SheetController<void>;
  readonly open: (view: BotHomeView) => void;
  readonly show: (view: BotHomeView) => void;
  /** `then` runs once the sheet is gone, so what it opens is not behind it. */
  readonly leave: (then?: () => void) => void;
  readonly close: () => void;
}

export function useBotHome(): BotHomeController {
  const sheet = useSheet();
  const [view, setView] = useState<BotHomeView>({ page: "tasks" });
  const after = useRef<() => void>(undefined);

  async function present() {
    await sheet.present();
    const then = after.current;
    after.current = undefined;
    then?.();
  }

  return {
    view,
    sheet,
    show: setView,
    open(next) {
      setView(next);
      void present();
    },
    leave(then) {
      after.current = then;
      sheet.cancel();
    },
    close: sheet.cancel,
  };
}
