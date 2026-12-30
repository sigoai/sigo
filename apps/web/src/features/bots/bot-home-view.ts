/** What a link asks of the Connectors of a Bot: to show them, or to add one. */
export const BOT_CONNECTORS_REQUESTS = ["show", "add"] as const;
export type BotConnectorsRequest = (typeof BOT_CONNECTORS_REQUESTS)[number];

/** What the link to a Bot page asks for, until it was done once. */
export interface BotHomeRequest {
  readonly connectors: BotConnectorsRequest | undefined;
  readonly outside?: string | undefined;
  readonly onTaken: () => void;
}

/**
 * What stands beside the conversation: `Conversations`, `Tasks`, `Settings`, or a page of one of
 * the last two (decisions 0225 and 0238).
 */
export type BotHomeView =
  | { readonly page: "conversations" }
  | { readonly page: "tasks" }
  | { readonly page: "task"; readonly taskId: string }
  | { readonly page: "settings" }
  | { readonly page: "model" }
  | { readonly page: "asks" }
  | { readonly page: "limits" }
  | { readonly page: "connectors"; readonly request?: BotConnectorsRequest }
  | { readonly page: "chatApps" }
  | { readonly page: "routines"; readonly routineId?: string }
  | { readonly page: "knowledge" }
  | { readonly page: "rules" }
  | { readonly page: "memory" }
  | { readonly page: "skills" }
  | { readonly page: "skill"; readonly slug: string }
  | { readonly page: "importSkill" }
  | { readonly page: "outsideList" }
  | { readonly page: "outside"; readonly id: string };

type BotHomePage = BotHomeView["page"];

/** The three words in the title row of the conversation. */
export type BotHomeTab = "conversations" | "tasks" | "settings";

export const BOT_HOME_TABS: readonly { readonly id: BotHomeTab; readonly label: string }[] = [
  { id: "conversations", label: "Conversations" },
  { id: "tasks", label: "Tasks" },
  { id: "settings", label: "Settings" },
];

/** What a page is called, in its own bar and on the way back to it. Those that are missing have names of their own. */
export const BOT_HOME_TITLES: Readonly<
  Record<Exclude<BotHomePage, "task" | "skill" | "outside">, string>
> = {
  conversations: "Conversations",
  tasks: "Tasks",
  settings: "Settings",
  model: "Model",
  asks: "Asks you",
  limits: "What Sigo makes sure of",
  connectors: "Connectors",
  chatApps: "Chat apps",
  routines: "Routines",
  knowledge: "Knowledge",
  rules: "Rules",
  memory: "Memory",
  skills: "Skills",
  importSkill: "Add a skill",
  outsideList: "Outside conversations",
};

type BotHomeParent = "tasks" | "settings" | "asks" | "knowledge" | "skills" | "outsideList";

const PARENTS: Readonly<Partial<Record<BotHomePage, BotHomeParent>>> = {
  task: "tasks",
  model: "settings",
  asks: "settings",
  connectors: "settings",
  chatApps: "settings",
  routines: "settings",
  knowledge: "settings",
  limits: "asks",
  rules: "knowledge",
  memory: "knowledge",
  skills: "knowledge",
  skill: "skills",
  importSkill: "skills",
  outsideList: "knowledge",
  outside: "outsideList",
};

/** The page that a page was opened from. `Conversations`, `Tasks` and `Settings` have none. */
export function botHomeParent({ page }: BotHomeView): BotHomeParent | undefined {
  return PARENTS[page];
}

export function botHomeTab({ page }: BotHomeView): BotHomeTab {
  if (page === "conversations") return page;
  return page === "tasks" || page === "task" ? "tasks" : "settings";
}
