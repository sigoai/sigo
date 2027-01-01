import { randomUUID } from "node:crypto";

import { z } from "zod";

import { createTestAccount, type TestAccount } from "../../../apps/server/test/accounts.ts";
import type { TestService } from "../../../apps/server/test/service.ts";
import { addWorkspaceMember } from "../../../apps/server/test/workspaces.ts";
import { POST_COMMENT_MUTATION } from "../../../contexts/comments/src/contract.ts";
import {
  CREATE_DOCUMENT_MUTATION,
  DELETE_DOCUMENT_MUTATION,
} from "../../../contexts/documents/src/contract.ts";
import {
  ARCHIVE_TASK_LABEL_MUTATION,
  CREATE_TASK_LABEL_MUTATION,
  CHANGE_TASK_RELATIONS_MUTATION,
  CREATE_TASK_MUTATION,
  CREATE_TASK_STATUS_MUTATION,
  DELETE_TASK_MUTATION,
  EDIT_TASK_LABEL_GROUPS_MUTATION,
  UPDATE_TASK_MUTATION,
} from "../../../contexts/tasks/src/contract.ts";
import { createWorkspaceHttpClient } from "../../../contexts/workspaces/src/client.ts";
import {
  CREATE_PROJECT_MUTATION,
  DELETE_PROJECT_MUTATION,
  UPDATE_PROJECT_MUTATION,
} from "../../../contexts/workspaces/src/contract.ts";
import {
  DEMO_DOCUMENTS,
  DEMO_LABELS,
  DEMO_PROJECTS,
  DEMO_TASKS,
  type DemoStatus,
  type DemoTask,
  type Person,
} from "./demo-content.ts";
import { DEMO_EXPLAINERS, type DemoExplainer } from "./demo-explainers.ts";
import { createSeedWorkspace, nextClientIp, seedRequest } from "./seed-workspace.ts";

// The `demo` data of a Workspace environment: writes the demo content through the same API that clients use, so it always fits the
// current contracts. Only the teammates' accounts and memberships go straight to D1: they never sign in.

const BLOCKED_STATUS = "status_demo_blocked";
const DAY_MS = 24 * 60 * 60 * 1000;

const createdTaskSchema = z.object({ task: z.object({ identifier: z.string() }) });

/** The statuses a Task passes through, so that Activity and Project progress have history. */
const STATUS_PATHS: Readonly<Record<DemoStatus, readonly string[]>> = {
  backlog: [],
  planned: [],
  in_progress: ["status_in_progress"],
  blocked: ["status_in_progress", BLOCKED_STATUS],
  in_review: ["status_in_progress", "status_in_review"],
  changes_requested: ["status_in_progress", "status_in_review", "status_changes_requested"],
  accepted: ["status_in_progress", "status_in_review", "status_accepted"],
  canceled: ["status_canceled"],
  duplicate: ["status_duplicate"],
};

/** Local calendar date `days` from today. */
function dateIn(days: number): string {
  const date = new Date(Date.now() + days * DAY_MS);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function lookup<T>(map: ReadonlyMap<string, T>, key: string): T {
  const value = map.get(key);
  if (value === undefined)
    throw new Error(`Demo content refers to "${key}", which does not exist.`);
  return value;
}

class DemoSeeder {
  readonly #service: TestService;
  readonly #people: Readonly<Record<Person, TestAccount>>;
  readonly #workspaceId: string;
  readonly #ids = new Map<string, string>();
  readonly #names = new Map<string, string>();

  constructor(
    service: TestService,
    people: Readonly<Record<Person, TestAccount>>,
    workspaceId: string,
  ) {
    this.#service = service;
    this.#people = people;
    this.#workspaceId = workspaceId;
    const entries = [
      ...Object.entries(people).map(([key, { accountId, name }]) => [
        `person:${key}`,
        accountId,
        `@${name}`,
      ]),
      ...DEMO_PROJECTS.map(({ key, name }) => [`project:${key}`, randomUUID(), name]),
      ...DEMO_TASKS.map(({ key, title }) => [`task:${key}`, randomUUID(), title]),
      ...DEMO_DOCUMENTS.map(({ key, title }) => [`doc:${key}`, randomUUID(), title]),
      ...DEMO_LABELS.map(({ key, name }) => [`label:${key}`, randomUUID(), name]),
    ] as const;
    for (const [key = "", id = "", name = ""] of entries) {
      this.#ids.set(key, id);
      this.#names.set(key, name);
    }
  }

  async #mutate(person: Person, type: string, payload: Record<string, unknown>) {
    const client = createWorkspaceHttpClient({
      serviceOrigin: this.#service.origin.origin,
      workspaceId: this.#workspaceId,
      getToken: () => this.#people[person].sessionToken,
      fetch: async (input, init) => {
        const request = new Request(input, init);
        const { pathname, search } = new URL(request.url);
        return this.#service.fetch(pathname + search, {
          method: request.method,
          headers: Object.fromEntries(request.headers),
          body: await request.text(),
          ip: nextClientIp(),
        });
      },
    });
    const { result } = await client.mutate({ mutationId: randomUUID(), type, payload });
    return result;
  }

  async #request(person: Person, path: string, body?: unknown): Promise<Response> {
    return seedRequest(this.#service, this.#people[person].sessionToken, path, body);
  }

  #mentions(markdown: string): string {
    return markdown.replaceAll(
      /\{\{(person|project|task|doc):([a-z-]+)\}\}/g,
      (_match, kind, key) => {
        const reference = `${kind}:${key}`;
        const target = kind === "person" ? "member" : kind === "doc" ? "document" : kind;
        return `[${lookup(this.#names, reference)}](sigo://${target}/${lookup(this.#ids, reference)})`;
      },
    );
  }

  async projects() {
    for (const project of DEMO_PROJECTS) {
      const id = lookup(this.#ids, `project:${project.key}`);
      await this.#mutate(project.lead ?? "ada", CREATE_PROJECT_MUTATION, {
        id,
        name: project.name,
        summary: project.summary,
        icon: project.icon,
        color: project.color,
        // Tasks can only join an open Project, so its final status is set after them.
        status: "planned",
        leadAccountId: project.lead && this.#people[project.lead].accountId,
        targetDate: project.target === undefined ? null : dateIn(project.target),
        repositories: project.repositories ?? [],
        briefMarkdown: this.#mentions(project.brief ?? ""),
      });
    }
  }

  async finishProjects() {
    for (const project of DEMO_PROJECTS) {
      const id = lookup(this.#ids, `project:${project.key}`);
      const person = project.lead ?? "ada";
      await this.#mutate(person, UPDATE_PROJECT_MUTATION, { id, status: project.status });
      if (project.deleted) await this.#mutate(person, DELETE_PROJECT_MUTATION, { id });
    }
  }

  async taskSettings() {
    await this.#mutate("ada", CREATE_TASK_STATUS_MUTATION, {
      id: BLOCKED_STATUS,
      name: "Blocked",
      description: "Waiting for something outside the team.",
      color: "label-red",
      category: "started",
    });
    const groups = { type: randomUUID(), area: randomUUID() };
    for (const [id, name, selection] of [
      [groups.type, "Type", "one"],
      [groups.area, "Area", "many"],
    ])
      await this.#mutate("ada", EDIT_TASK_LABEL_GROUPS_MUTATION, {
        kind: "create",
        id,
        name,
        selection,
      });
    for (const label of DEMO_LABELS)
      await this.#mutate("ada", CREATE_TASK_LABEL_MUTATION, {
        id: lookup(this.#ids, `label:${label.key}`),
        name: label.name,
        color: label.color,
        groupId: label.group && groups[label.group],
      });
  }

  async tasks() {
    for (const task of DEMO_TASKS) await this.#task(task);
    await this.#relations();
    for (const label of DEMO_LABELS)
      if ("archived" in label)
        await this.#mutate("ada", ARCHIVE_TASK_LABEL_MUTATION, {
          id: lookup(this.#ids, `label:${label.key}`),
        });
  }

  async #relations() {
    const id = (key: string) => lookup(this.#ids, `task:${key}`);
    const add = DEMO_TASKS.flatMap((task) =>
      [
        ...(task.blockedBy ?? []).map((key) => ["blocked_by", key] as const),
        ...(task.relatedTo ?? []).map((key) => ["related_to", key] as const),
        ...(task.duplicateOf ? [["duplicate_of", task.duplicateOf] as const] : []),
      ].map(([kind, key]) => ({ kind, taskId: id(task.key), relatedTaskId: id(key) })),
    );
    await this.#mutate("ada", CHANGE_TASK_RELATIONS_MUTATION, { add });
  }

  async #task(task: DemoTask) {
    const id = lookup(this.#ids, `task:${task.key}`);
    const person = task.owner ?? "ada";
    const created = await this.#mutate("ada", CREATE_TASK_MUTATION, {
      id,
      title: task.title,
      statusId: task.status === "backlog" ? "status_backlog" : "status_planned",
      priority: task.priority ?? "none",
      assignee: task.owner
        ? { kind: "member", accountId: this.#people[task.owner].accountId }
        : null,
      dueDate: task.due === undefined ? null : dateIn(task.due),
      labelIds: (task.labels ?? []).map((label) => lookup(this.#ids, `label:${label}`)),
      ...(task.project && { projectId: lookup(this.#ids, `project:${task.project}`) }),
      ...(task.parent && { parentTaskId: lookup(this.#ids, `task:${task.parent}`) }),
      ...(task.description && {
        descriptionSource: "markdown",
        descriptionMarkdown: this.#mentions(task.description),
      }),
    });
    const { identifier } = createdTaskSchema.parse(created).task;
    this.#names.set(`task:${task.key}`, `${identifier} ${task.title}`);
    const path = STATUS_PATHS[task.status];
    for (const [index, statusId] of path.entries())
      await this.#mutate(person, UPDATE_TASK_MUTATION, {
        id,
        statusId,
        ...(task.via &&
          index === path.length - 1 && { via: task.via.agent, reason: task.via.reason }),
      });
    for (const [author, body] of task.comments ?? [])
      await this.#mutate(author, POST_COMMENT_MUTATION, {
        id: randomUUID(),
        subject: { kind: "task", id: id },
        body,
      });
    if (task.deleted) await this.#mutate("ada", DELETE_TASK_MUTATION, { id });
  }

  async documents() {
    for (const document of DEMO_DOCUMENTS) {
      const id = lookup(this.#ids, `doc:${document.key}`);
      await this.#mutate(document.author, CREATE_DOCUMENT_MUTATION, {
        id,
        title: document.title,
        icon: document.icon,
        ...(document.parent && { parentId: lookup(this.#ids, `doc:${document.parent}`) }),
        ...(document.project && { projectId: lookup(this.#ids, `project:${document.project}`) }),
      });
      if (document.markdown) {
        const path = `/v1/workspaces/${this.#workspaceId}/rooms/${encodeURIComponent(`document-body:${id}`)}/document`;
        const { base } = z
          .object({ base: z.string() })
          .parse(await (await this.#request(document.author, path)).json());
        await this.#request(document.author, path, {
          base,
          markdown: this.#mentions(document.markdown),
          decisions: [],
        });
      }
      if (document.deleted) await this.#mutate(document.author, DELETE_DOCUMENT_MUTATION, { id });
    }
  }

  async explainers() {
    for (const explainer of DEMO_EXPLAINERS) await this.#explainer(explainer);
  }

  async #explainer(explainer: DemoExplainer) {
    let id: string | undefined;
    for (const html of explainer.versions) {
      const response = await this.#request(explainer.author, "/v1/explainers", {
        ...(id && { id }),
        title: explainer.title,
        html,
        sourceNote: explainer.sourceNote,
        origin: {
          conversation: { agent: explainer.agent, id: `demo-${explainer.author}` },
          repository: {
            root: "/Users/demo/acme-pay",
            commit: "4f1c".repeat(10),
            sourceFiles: explainer.sourceFiles,
          },
        },
      });
      id = z.object({ id: z.uuid() }).parse(await response.json()).id;
    }
    if (!id || !explainer.shared) return;
    const shared = await this.#request(explainer.author, `/v1/explainers/${id}/share`, {
      workspaceId: this.#workspaceId,
      ...(explainer.project && { projectId: lookup(this.#ids, `project:${explainer.project}`) }),
    });
    const { entryId } = z.object({ entryId: z.uuid() }).parse(await shared.json());
    const comments = `/v1/explainers/shared/${this.#workspaceId}/${entryId}/comments`;
    const html = explainer.versions.at(-1) ?? "";
    for (const thread of explainer.threads ?? []) {
      const threadId = randomUUID();
      const [first, ...replies] = thread.messages;
      if (!first) continue;
      const paragraphs = [...html.matchAll(/<p>(.*?)<\/p>/g)].map((match) => match[1]);
      const start = thread.paragraph.indexOf(thread.quote);
      const end = start + thread.quote.length;
      await this.#request(first[0], comments, {
        kind: "create",
        id: threadId,
        version: explainer.versions.length,
        anchor: {
          kind: "text",
          path: `/main[1]/p[${paragraphs.indexOf(thread.paragraph) + 1}]`,
          start,
          end,
          quote: thread.quote,
          prefix: thread.paragraph.slice(0, start),
          suffix: thread.paragraph.slice(end),
          uniqueAtCapture: true,
        },
        text: first[1],
      });
      for (const [author, text] of replies)
        await this.#request(author, comments, { kind: "reply", id: randomUUID(), threadId, text });
      if (thread.resolved)
        await this.#request(explainer.author, comments, { kind: "resolve", threadId });
    }
  }
}

/** Adds the Workspace **Acme Payments** with four people, owned by the fake GitHub account. */
export async function seedDemoWorkspace(service: TestService, ada: TestAccount): Promise<void> {
  const d1 = await service.d1();
  const people = {
    ada,
    mei: await createTestAccount(d1, { name: "Mei Chen" }),
    sam: await createTestAccount(d1, { name: "Sam Rivera" }),
    jordan: await createTestAccount(d1, { name: "Jordan Park" }),
  };
  const workspaceId = await createSeedWorkspace(service, ada, {
    name: "Acme Payments",
    key: "PAY",
    color: "tile-2",
  });
  for (const [person, role] of [
    ["mei", "member"],
    ["sam", "member"],
    ["jordan", "guest"],
  ] as const)
    await addWorkspaceMember(d1, workspaceId, people[person], { role, invitedBy: ada });

  const seeder = new DemoSeeder(service, people, workspaceId);
  await seeder.projects();
  await seeder.taskSettings();
  await seeder.tasks();
  await seeder.documents();
  await seeder.explainers();
  await seeder.finishProjects();
}
