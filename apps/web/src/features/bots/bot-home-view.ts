/** What a link asks of the Connectors of a Bot: to show them, or to add one. */
export const BOT_CONNECTORS_REQUESTS = ["show", "add"] as const;
export type BotConnectorsRequest = (typeof BOT_CONNECTORS_REQUESTS)[number];

/** What the link to a Bot page asks for, until it was done once. */
export interface BotHomeRequest {
  readonly connectors: BotConnectorsRequest | undefined;
  readonly outside?: string | undefined;
  /** The page of this Task. */
  readonly task?: string | undefined;
  /** The `seq` of a message in the conversation that the address names, or in the one of `task`. */
  readonly message?: number | undefined;
  readonly onTaken: () => void;
}

/**
 * What stands beside the conversation: `Conversations`, `Tasks`, `About`, `Settings`, or a page of one of the last
 * three (decisions 0238 and 0255).
 */
export type BotHomeView =
  | { readonly page: "conversations" }
  | { readonly page: "tasks" }
  | { readonly page: "task"; readonly taskId: string }
  | { readonly page: "about" }
  | { readonly page: "settings" }
  | { readonly page: "model" }
  | { readonly page: "asks" }
  | { readonly page: "limits" }
  | { readonly page: "connectors"; readonly request?: BotConnectorsRequest }
  | { readonly page: "chatApps" }
  | { readonly page: "routines"; readonly routineId?: string }
  | { readonly page: "rules" }
  | { readonly page: "memory" }
  | { readonly page: "skills" }
  | { readonly page: "skill"; readonly slug: string }
  | { readonly page: "importSkill" }
  | { readonly page: "outsideList" }
  | { readonly page: "outside"; readonly id: string };

type BotHomePage = BotHomeView["page"];

/** The tabs at the top of Bot home: where it talks, what it does, who it is, and how it is set up. */
export const BOT_HOME_TABS = ["conversations", "tasks", "about", "settings"] as const;
export type BotHomeTab = (typeof BOT_HOME_TABS)[number];

/** What a page is called, in its own bar and on the way back to it. Those that are missing have names of their own. */
export const BOT_HOME_TITLES: Readonly<
  Record<Exclude<BotHomePage, "task" | "skill" | "outside">, string>
> = {
  conversations: "Conversations",
  tasks: "Tasks",
  about: "About",
  settings: "Settings",
  model: "Model",
  asks: "Asks you",
  limits: "What Sigo makes sure of",
  connectors: "Connectors",
  chatApps: "Chat apps",
  routines: "Routines",
  rules: "Rules",
  memory: "Memory",
  skills: "Skills",
  importSkill: "Add a skill",
  outsideList: "Outside conversations",
};

type BotHomeParent = BotHomeTab | "asks" | "chatApps" | "skills" | "outsideList";

const PARENTS: Readonly<Partial<Record<BotHomePage, BotHomeParent>>> = {
  task: "tasks",
  model: "settings",
  asks: "settings",
  connectors: "settings",
  chatApps: "settings",
  limits: "asks",
  rules: "about",
  memory: "about",
  skills: "about",
  routines: "about",
  skill: "skills",
  importSkill: "skills",
  outsideList: "chatApps",
  outside: "outsideList",
};

/** The page that a page was opened from. The tabs have none. */
export function botHomeParent({ page }: BotHomeView): BotHomeParent | undefined {
  return PARENTS[page];
}

/** The tab that a page is in. */
export function botHomeTab({ page }: BotHomeView): BotHomeTab {
  if (page === "conversations" || page === "tasks" || page === "about" || page === "settings")
    return page;
  const parent = PARENTS[page];
  return parent ? botHomeTab({ page: parent }) : "about";
}
