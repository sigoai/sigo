/** What a link asks of the Connectors of a Bot: to show them, or to add one. */
export const BOT_CONNECTORS_REQUESTS = ["show", "add"] as const;
export type BotConnectorsRequest = (typeof BOT_CONNECTORS_REQUESTS)[number];

/** What the link to a Bot page asks for, until it was done once. */
export interface BotHomeRequest {
  readonly connectors: BotConnectorsRequest | undefined;
  readonly onTaken: () => void;
}

/** What stands beside the conversation: `Tasks`, `Settings`, or a page of one of them (decision 0220). */
export type BotHomeView =
  | { readonly page: "tasks" }
  | { readonly page: "task"; readonly taskId: string }
  | { readonly page: "settings" }
  | { readonly page: "model" }
  | { readonly page: "asks" }
  | { readonly page: "limits" }
  | { readonly page: "connectors"; readonly request?: BotConnectorsRequest }
  | { readonly page: "routines" }
  | { readonly page: "knowledge" }
  | { readonly page: "rules" }
  | { readonly page: "memory" }
  | { readonly page: "skills" }
  | { readonly page: "skill"; readonly slug: string }
  | { readonly page: "importSkill" };

type BotHomePage = BotHomeView["page"];

/** The two words in the title row of the conversation. */
export type BotHomeTab = "tasks" | "settings";

export const BOT_HOME_TABS: readonly { readonly id: BotHomeTab; readonly label: string }[] = [
  { id: "tasks", label: "Tasks" },
  { id: "settings", label: "Settings" },
];

/** What a page is called, in its own bar and on the way back to it. A Task and a skill have names of their own. */
export const BOT_HOME_TITLES: Readonly<Record<Exclude<BotHomePage, "task" | "skill">, string>> = {
  tasks: "Tasks",
  settings: "Settings",
  model: "Model",
  asks: "Asks you",
  limits: "What Sigo makes sure of",
  connectors: "Connectors",
  routines: "Routines",
  knowledge: "Knowledge",
  rules: "Rules",
  memory: "Memory",
  skills: "Skills",
  importSkill: "Add a skill",
};

type BotHomeParent = "tasks" | "settings" | "asks" | "knowledge" | "skills";

const PARENTS: Readonly<Partial<Record<BotHomePage, BotHomeParent>>> = {
  task: "tasks",
  model: "settings",
  asks: "settings",
  connectors: "settings",
  routines: "settings",
  knowledge: "settings",
  limits: "asks",
  rules: "knowledge",
  memory: "knowledge",
  skills: "knowledge",
  skill: "skills",
  importSkill: "skills",
};

/** The page that a page was opened from. `Tasks` and `Settings` have none. */
export function botHomeParent({ page }: BotHomeView): BotHomeParent | undefined {
  return PARENTS[page];
}

export function botHomeTab({ page }: BotHomeView): BotHomeTab {
  return page === "tasks" || page === "task" ? "tasks" : "settings";
}
