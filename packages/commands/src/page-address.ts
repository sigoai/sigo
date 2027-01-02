import { z } from "zod";

export const pageRouteRoots = ["workspaces", "explainers", "computers"] as const;

type Common = { service?: string | undefined; settings?: string | undefined };
type Workspace = { address: string; workspaceSettings?: string | undefined };
type Computer = { environmentId: string };

export type Page = Common &
  (
    | { kind: "home" }
    | { kind: "workspaces" }
    | (Workspace & { kind: "workspace" })
    | (Workspace & { kind: "task"; taskId: string; comment?: string | undefined })
    | (Workspace & {
        kind: "tasks";
        view?: string | undefined;
        label?: string | undefined;
        status?: string | undefined;
        /** The text of `Find in view`. */
        find?: string | undefined;
      })
    | (Workspace & { kind: "projects" })
    | (Workspace & { kind: "project"; project: string })
    | (Workspace & { kind: "documents" })
    | (Workspace & { kind: "document"; document: string; comment?: string | undefined })
    | (Workspace & { kind: "sharedExplainers" })
    | (Workspace & { kind: "sharedExplainer"; explainerId: string })
    | { kind: "explainers" }
    | { kind: "explainer"; explainerId: string }
    | (Computer & { kind: "computer" })
    | (Computer & { kind: "space"; coreId: string; spaceId: string; tab?: string | undefined })
    | (Computer & { kind: "terminal"; coreId: string; terminalId: string })
    | (Computer & {
        kind: "bot";
        botId: string;
        /** The conversation in place of the Main conversation. */
        conversation?: string | undefined;
        /** A conversation outside Sigo that Bot home shows. */
        outside?: string | undefined;
        /** The question that waits for the owner. */
        decision?: string | undefined;
        /** The Task of the Bot that Bot home shows. */
        task?: string | undefined;
        /** The place of a message in the conversation that the address names. */
        message?: string | undefined;
        /** Opens the Connectors of the Bot. */
        connectors?: string | undefined;
      })
    | (Computer & { kind: "newBot" })
    | (Computer & { kind: "localTask"; botId: string; taskId: string })
    | (Computer & { kind: "connector"; connectionId: string })
  );

const text = z
  .string()
  .min(1)
  .refine((value) => !/[\p{Cc}\p{Cs}]/u.test(value));
const id = text.refine((value) => value !== "." && value !== "..");
const address = z
  .string()
  .min(2)
  .max(63)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/i)
  .refine((value) => !pageRouteRoots.some((root) => value.toLowerCase() === root));
const botId = id.refine((value) => value !== "new");
const common = { service: text.optional(), settings: text.optional() };
const workspace = { ...common, address, workspaceSettings: text.optional() };
const computer = { ...common, environmentId: id };
export const pageSchema: z.ZodType<Page> = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("home"), ...common }),
  z.strictObject({ kind: z.literal("workspaces"), ...common }),
  z.strictObject({ kind: z.literal("workspace"), ...workspace }),
  z.strictObject({ kind: z.literal("task"), ...workspace, taskId: id, comment: text.optional() }),
  z.strictObject({
    kind: z.literal("tasks"),
    ...workspace,
    view: text.optional(),
    label: text.optional(),
    status: text.optional(),
    find: text.optional(),
  }),
  z.strictObject({ kind: z.literal("projects"), ...workspace }),
  z.strictObject({ kind: z.literal("project"), ...workspace, project: id }),
  z.strictObject({ kind: z.literal("documents"), ...workspace }),
  z.strictObject({
    kind: z.literal("document"),
    ...workspace,
    document: id,
    comment: text.optional(),
  }),
  z.strictObject({ kind: z.literal("sharedExplainers"), ...workspace }),
  z.strictObject({ kind: z.literal("sharedExplainer"), ...workspace, explainerId: id }),
  z.strictObject({ kind: z.literal("explainers"), ...common }),
  z.strictObject({ kind: z.literal("explainer"), ...common, explainerId: id }),
  z.strictObject({ kind: z.literal("computer"), ...computer }),
  z.strictObject({
    kind: z.literal("space"),
    ...computer,
    coreId: id,
    spaceId: id,
    tab: text.optional(),
  }),
  z.strictObject({ kind: z.literal("terminal"), ...computer, coreId: id, terminalId: id }),
  z.strictObject({
    kind: z.literal("bot"),
    ...computer,
    botId,
    conversation: text.optional(),
    outside: text.optional(),
    decision: text.optional(),
    task: text.optional(),
    message: text.optional(),
    connectors: text.optional(),
  }),
  z.strictObject({ kind: z.literal("newBot"), ...computer }),
  z.strictObject({ kind: z.literal("localTask"), ...computer, botId, taskId: id }),
  z.strictObject({ kind: z.literal("connector"), ...computer, connectionId: id }),
]);

function pathSegments(page: Page): string[] {
  switch (page.kind) {
    case "home":
      return [];
    case "workspaces":
      return ["workspaces"];
    case "workspace":
      return [page.address];
    case "tasks":
      return [page.address, "tasks"];
    case "task":
      return [page.address, "tasks", page.taskId];
    case "projects":
      return [page.address, "projects"];
    case "project":
      return [page.address, "projects", page.project];
    case "documents":
      return [page.address, "documents"];
    case "document":
      return [page.address, "documents", page.document];
    case "sharedExplainers":
      return [page.address, "explainers"];
    case "sharedExplainer":
      return [page.address, "explainers", page.explainerId];
    case "explainers":
      return ["explainers"];
    case "explainer":
      return ["explainers", page.explainerId];
    case "computer":
      return ["computers", page.environmentId];
    case "space":
      return ["computers", page.environmentId, "spaces", page.coreId, page.spaceId];
    case "terminal":
      return ["computers", page.environmentId, "terminals", page.coreId, page.terminalId];
    case "bot":
      return ["computers", page.environmentId, "bots", page.botId];
    case "newBot":
      return ["computers", page.environmentId, "bots", "new"];
    case "localTask":
      return ["computers", page.environmentId, "bots", page.botId, "tasks", page.taskId];
    case "connector":
      return ["computers", page.environmentId, "connectors", page.connectionId];
  }
}

export function buildPageAddress(page: Page, defaultService?: string): string {
  const path = pathSegments(page);
  const query = new URLSearchParams();
  if (page.kind === "space" && page.tab) query.set("tab", page.tab);
  if (page.kind === "tasks") {
    if (page.view) query.set("view", page.view);
    if (page.label) query.set("label", page.label);
    if (page.status) query.set("status", page.status);
    if (page.find) query.set("find", page.find);
  }
  if (page.kind === "bot") {
    if (page.conversation) query.set("conversation", page.conversation);
    if (page.outside) query.set("outside", page.outside);
    if (page.decision) query.set("decision", page.decision);
    if (page.task) query.set("task", page.task);
    if (page.message) query.set("message", page.message);
    if (page.connectors) query.set("connectors", page.connectors);
  }
  if ("comment" in page && page.comment) query.set("comment", page.comment);
  if ("workspaceSettings" in page && page.workspaceSettings)
    query.set("workspaceSettings", page.workspaceSettings);
  if (page.service && page.service !== defaultService) query.set("service", page.service);
  if (page.settings) query.set("settings", page.settings);
  const search = query.toString();
  return (
    "/" +
    path.map((part) => encodeURIComponent(part).replaceAll("'", "%27")).join("/") +
    (search ? "?" + search : "")
  );
}

function readComputer(parts: string[]) {
  const [, environmentId, section, id, resource, taskId] = parts;
  if (parts.length === 2) return { kind: "computer", environmentId };
  if (parts.length === 4) {
    if (section === "connectors") return { kind: "connector", environmentId, connectionId: id };
    if (section === "bots")
      return id === "new"
        ? { kind: "newBot", environmentId }
        : { kind: "bot", environmentId, botId: id };
  }
  if (parts.length === 5) {
    if (section === "spaces")
      return { kind: "space", environmentId, coreId: id, spaceId: resource };
    if (section === "terminals")
      return { kind: "terminal", environmentId, coreId: id, terminalId: resource };
  }
  if (parts.length === 6 && section === "bots" && resource === "tasks") {
    return { kind: "localTask", environmentId, botId: id, taskId };
  }
}

function readPath(parts: string[]) {
  if (parts.length === 0) return { kind: "home" };
  const [address, section, resource] = parts;
  if (address === "computers") return readComputer(parts);
  if (address === "workspaces") return parts.length === 1 ? { kind: "workspaces" } : undefined;
  if (address === "explainers") {
    if (parts.length === 1) return { kind: "explainers" };
    if (parts.length === 2) return { kind: "explainer", explainerId: section };
    return;
  }
  if (parts.length === 1) return { kind: "workspace", address };
  if (parts.length === 2) {
    if (section === "tasks" || section === "projects" || section === "documents")
      return { kind: section, address };
    if (section === "explainers") return { kind: "sharedExplainers", address };
  }
  if (parts.length === 3) {
    if (section === "tasks") return { kind: "task", address, taskId: resource };
    if (section === "projects") return { kind: "project", address, project: resource };
    if (section === "documents") return { kind: "document", address, document: resource };
    if (section === "explainers")
      return { kind: "sharedExplainer", address, explainerId: resource };
  }
}

const queryKeys = new Set([
  "service",
  "settings",
  "workspaceSettings",
  "view",
  "label",
  "status",
  "find",
  "comment",
  "tab",
  "conversation",
  "outside",
  "decision",
  "task",
  "message",
  "connectors",
]);

/**
 * The same address without the query that other programs add to a shared link, such as `utm_source`. The path names the
 * page, so they change nothing. Home keeps its query: there the former addresses stay unknown.
 */
export function dropForeignQuery(input: string): string {
  const at = input.indexOf("?");
  if (at < 2) return input;
  const pairs = input.slice(at + 1).split("&");
  const own = pairs.filter((pair) =>
    [...new URLSearchParams(pair).keys()].some((key) => queryKeys.has(key)),
  );
  return input.slice(0, at) + (own.length > 0 ? "?" + own.join("&") : "");
}

/** What an address names. */
export type ParsedPage = Page | { kind: "unknown" };

/** Parse a site-relative path and query. Split before decoding so an id can contain a slash. */
export function parsePageAddress(input: string): ParsedPage {
  const unknown = { kind: "unknown" } as const;
  const [path, search = "", extra] = input.split("?");
  if (!path?.startsWith("/") || extra !== undefined || input.includes("#") || /\p{Cs}/u.test(input))
    return unknown;
  let parts: string[];
  try {
    parts = path === "/" ? [] : path.slice(1).split("/").map(decodeURIComponent);
    // URLSearchParams tolerates broken escapes and replaces invalid UTF-8.
    decodeURIComponent(search);
  } catch {
    return unknown;
  }
  const page = readPath(parts);
  if (!page) return unknown;
  const query = new URLSearchParams(search);
  for (const key of query.keys()) {
    if (!queryKeys.has(key) || query.getAll(key).length !== 1) return unknown;
  }
  return pageSchema.safeParse({ ...page, ...Object.fromEntries(query) }).data ?? unknown;
}
