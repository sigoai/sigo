export { WorkspaceGrants } from "../../src/api.ts";
import { allocateManualOrderKeys } from "@sigo/tasks/contract";
import { z } from "zod";

import {
  CollabRoom,
  WorkspaceStore as BaseServerWorkspaceStore,
  handleApiRequest,
  sweepApi,
  type ApiEnv,
  type RelayControlPort,
} from "../../src/api.ts";

export { CloudEnvironmentDO, CollabRoom, ExplainerStore } from "../../src/api.ts";

// Test-only Worker entry for 10,000-Task performance budget acceptance (SIGO-656, Decision 0124).
// Runs the 100% unmodified production `WorkspaceStore` and `CollabRoom` classes, adding only a fast
// SQLite seeding RPC (`POST /__test/seed-tasks`) so Playwright can seed 10,000 realistic Tasks in one
// transaction without altering any production sync, query, or mutation path. Never deployed.

const seedTasksInputSchema = z.object({
  workspaceId: z.string().min(1),
  count: z.number().int().min(1).max(20_000),
  ownerAccountIds: z.array(z.string().min(1)).min(1),
  projectId: z.uuid().optional(),
  nested: z.boolean().optional(),
  labels: z.boolean().optional(),
  extraLabels: z.number().int().min(0).max(498).optional(),
  comments: z.number().int().min(0).max(100_000).optional(),
  /** Comments on one Task, besides `comments`: `discussionTask` names it. */
  discussionTask: z.number().int().min(1).optional(),
  discussion: z.number().int().min(0).max(5_000).optional(),
  /** Tasks with a comment that the first owner has not read. Every tenth one mentions them. */
  updates: z.number().int().min(0).max(20_000).optional(),
});

const STATUS_CYCLE = [
  "status_in_progress",
  "status_in_review",
  "status_changes_requested",
  "status_planned",
  "status_planned",
  "status_backlog",
  "status_backlog",
  "status_accepted",
  "status_accepted",
  "status_canceled",
] as const;

const PRIORITY_CYCLE = ["urgent", "high", "medium", "low", "none"] as const;

function bulkTaskId(number: number) {
  return `01930000-0000-7000-8000-${String(number).padStart(12, "0")}`;
}

const COMMENT_WORDS =
  "the payment export failed again after settlement because `refund_id` was missing so we retry once and log it before release".split(
    " ",
  );

/** Text of about 500 characters that differs from comment to comment, so nothing compresses it away. */
function bulkCommentBody(index: number): string {
  let body = `Comment ${String(index)}:`;
  let seed = index * 7_919 + 17;
  const length = 200 + (seed % 600);
  while (body.length < length) {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    body += ` ${COMMENT_WORDS[seed % COMMENT_WORDS.length] ?? ""}`;
  }
  return body;
}

/** Threads of one to four comments, 2.5 comments each on average. */
function seedBulkComments(
  sql: DurableObjectStorage["sql"],
  input: {
    readonly prefix: string;
    readonly comments: number;
    readonly taskOf: (thread: number) => number;
    readonly authorIds: readonly string[];
    readonly now: number;
  },
): void {
  let threadId = "";
  let repliesLeft = 0;
  let threads = 0;
  for (let index = 1; index <= input.comments; index += 1) {
    const id = `${input.prefix}-0000-7000-8000-${String(index).padStart(12, "0")}`;
    if (repliesLeft === 0) {
      threadId = id;
      repliesLeft = threads % 4;
      threads += 1;
      sql.exec(
        "INSERT INTO comment_threads (id, subject_kind,subject_id) VALUES (?, 'task',?)",
        id,
        bulkTaskId(input.taskOf(threads)),
      );
    } else {
      repliesLeft -= 1;
    }
    sql.exec(
      `INSERT INTO comments (id, thread_id, body, author_id, author_name, via, created_at)
       VALUES (?, ?, ?, ?, 'Benchmark member', ?, ?)`,
      id,
      threadId,
      bulkCommentBody(index),
      input.authorIds[index % input.authorIds.length] ?? "test-owner",
      index % 5 === 0 ? "Codex" : null,
      input.now - (input.comments - index) * 1_000,
    );
  }
}

/** Something new on `count` Tasks for one person: the first comment of the first thread of each. */
function seedBulkUpdates(sql: DurableObjectStorage["sql"], accountId: string, count: number): void {
  sql.exec(
    `INSERT INTO comment_update_items (account_id, subject_key, kind, comment_id, follows, at)
     SELECT ?, 'task:' || first.task_id, 'comment', c.id, 1, c.created_at
     FROM (SELECT subject_id AS task_id, min(id) AS id FROM comment_threads GROUP BY subject_id LIMIT ?) first
     JOIN comments c ON c.id = first.id`,
    accountId,
    count,
  );
  sql.exec("UPDATE comment_update_items SET is_mention = 1 WHERE seq % 10 = 0");
  sql.exec(`INSERT INTO comment_mentions (comment_id, kind, target_id, first_at)
    SELECT comment_id, 'member', account_id, at FROM comment_update_items WHERE is_mention = 1`);
  sql.exec(`UPDATE comments SET excerpt = substr(body, 1, 160)
    WHERE id IN (SELECT comment_id FROM comment_update_items)`);
}

export class WorkspaceStore extends BaseServerWorkspaceStore {
  async seedBulkTasksForTest(input: {
    readonly workspaceId: string;
    readonly count: number;
    readonly ownerAccountIds: readonly string[];
    readonly projectId?: string | undefined;
    readonly nested?: boolean | undefined;
    readonly labels?: boolean | undefined;
    readonly extraLabels?: number | undefined;
    readonly comments?: number | undefined;
    readonly discussion?: number | undefined;
    readonly discussionTask?: number | undefined;
    readonly updates?: number | undefined;
  }): Promise<{ readonly seeded: number; readonly seq: number }> {
    await this.syncRosterFromD1(input.workspaceId);
    const now = Date.now();
    const primaryOwner = input.ownerAccountIds[0] ?? "test-owner";
    const manualKeys = allocateManualOrderKeys(input.count);

    this.ctx.storage.transactionSync(() => {
      const sql = this.ctx.storage.sql;
      if (input.labels) {
        for (const [id, name, color, target] of [
          ["perf-checkout", "Checkout", "label-violet", null],
          ["perf-checkouts", "Checkouts", "label-violet", "perf-checkout"],
          ["perf-safari", "Safari", "label-blue", null],
        ] as const) {
          sql.exec(
            `INSERT INTO task_labels (id, name, name_key, color, merged_into_id, created_by, updated_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            id,
            name,
            name.toLowerCase(),
            color,
            target,
            primaryOwner,
            primaryOwner,
            now,
            now,
          );
        }
      }
      const extraLabels = input.extraLabels ?? 0;
      for (let index = 0; index < extraLabels; index += 1) {
        const name = `Vocabulary ${String(index).padStart(3, "0")}`;
        sql.exec(
          `INSERT INTO task_labels (id, name, name_key, color, created_by, updated_by, created_at, updated_at)
           VALUES (?, ?, ?, 'label-violet', ?, ?, ?, ?)`,
          `perf-vocabulary-${index}`,
          name,
          name.toLowerCase(),
          primaryOwner,
          primaryOwner,
          now,
          now,
        );
      }
      for (let index = 1; index <= input.count; index += 1) {
        const statusId = STATUS_CYCLE[(index - 1) % STATUS_CYCLE.length] ?? "status_planned";
        const priority = PRIORITY_CYCLE[(index - 1) % PRIORITY_CYCLE.length] ?? "none";
        const assignedAccountId =
          index % 3 === 0
            ? null
            : (input.ownerAccountIds[(index - 1) % input.ownerAccountIds.length] ?? primaryOwner);
        const dueDate = index % 17 === 0 ? "2026-12-10" : index % 13 === 0 ? "2026-12-15" : null;
        const isNeedle = index === input.count;
        const title = isNeedle
          ? `Perf needle task #${String(index)}`
          : `Benchmark payment workflow task #${String(index)}`;
        const descriptionMarkdown = isNeedle
          ? "Contains unique token quasar-10k-needle for offline Cmd+K latency verification."
          : index % 20 === 0
            ? `Checkout retry audit details for batch ${String(index)}.`
            : "";
        const id = bulkTaskId(index);
        // Grow four independent chains per hundred rows, keeping the list mixed
        // with ordinary top-level Tasks and preserving the existing state counts.
        const slot = (index - 1) % 100;
        const hasParent = input.nested && slot >= 10 && [1, 4, 6, 9].includes(slot % 10);
        const parentTaskId = hasParent ? bulkTaskId(index - 10) : null;
        const ts = now - (input.count - index) * 100;

        sql.exec(
          `INSERT OR REPLACE INTO tasks (
            id, number, title, status_id, priority, assignee, due_date,
            description_markdown, description_source, project_id, parent_task_id, sub_task_order_key, manual_order_key,
            created_by, created_at, updated_at, deleted_at, deleted_by, deleted_by_name
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'client', ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL)`,
          id,
          index,
          title,
          statusId,
          priority,
          assignedAccountId
            ? JSON.stringify({ kind: "member", accountId: assignedAccountId })
            : null,
          dueDate,
          descriptionMarkdown,
          index % 2 === 1 && !parentTaskId ? (input.projectId ?? null) : null,
          parentTaskId,
          parentTaskId ? "a0" : null,
          manualKeys[index - 1],
          primaryOwner,
          ts,
          ts,
        );
        if (input.labels && (index % 10 === 1 || index % 10 === 8)) {
          sql.exec(
            "INSERT INTO task_label_assignments (task_id, label_id) VALUES (?, 'perf-checkout'), (?, 'perf-checkouts'), (?, 'perf-safari')",
            id,
            id,
            id,
          );
        }
        if (extraLabels > 0) {
          sql.exec(
            "INSERT INTO task_label_assignments (task_id, label_id) VALUES (?, ?)",
            id,
            `perf-vocabulary-${index % extraLabels}`,
          );
        }
        if (input.projectId && statusId === "status_accepted") {
          sql.exec(
            `INSERT OR REPLACE INTO task_events (id, task_id, kind, actor_account_id, actor_name, to_value, created_at)
             VALUES (?, ?, 'created', ?, 'Benchmark member', ?, ?)`,
            `completed-${id}`,
            id,
            primaryOwner,
            title,
            ts,
          );
        }
      }

      const authorIds = input.ownerAccountIds;
      seedBulkComments(sql, {
        prefix: "01940000",
        comments: input.comments ?? 0,
        taskOf: (thread) => (thread % input.count) + 1,
        authorIds,
        now,
      });
      seedBulkComments(sql, {
        prefix: "01950000",
        comments: input.discussion ?? 0,
        taskOf: () => input.discussionTask ?? 1,
        authorIds,
        now,
      });

      sql.exec(`
        INSERT OR IGNORE INTO comment_followers (subject_key, account_id, following)
        SELECT 'task:' || id, created_by, 1 FROM tasks
        UNION SELECT 'task:' || id, json_extract(assignee, '$.accountId'), 1 FROM tasks WHERE json_extract(assignee, '$.kind') = 'member'
        UNION SELECT t.subject_kind || ':' || t.subject_id, c.author_id, 1
        FROM comments c JOIN comment_threads t ON t.id = c.thread_id
      `);
      seedBulkUpdates(sql, primaryOwner, input.updates ?? 0);

      sql.exec(
        "INSERT INTO ws_counters (name, value) VALUES ('task_number', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value",
        input.count,
      );
      sql.exec(
        "INSERT INTO ws_meta (key, value) VALUES ('seq', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        String(input.count),
      );
    });

    return { seeded: input.count, seq: input.count };
  }
}

interface Env extends ApiEnv {
  WORKSPACE_STORE: DurableObjectNamespace<WorkspaceStore>;
  COLLAB_ROOM: DurableObjectNamespace<CollabRoom>;
  RELAY_CONTROL: RelayControlPort;
}

export default {
  async fetch(request, env, context) {
    const url = new URL(request.url);
    if (url.pathname === "/__test/seed-tasks" && request.method === "POST") {
      const parsed = seedTasksInputSchema.safeParse(await request.json());
      if (!parsed.success) {
        return Response.json({ error: "invalid_seed_input" }, { status: 400 });
      }
      const result = await env.WORKSPACE_STORE.getByName(
        parsed.data.workspaceId,
      ).seedBulkTasksForTest(parsed.data);
      return Response.json(result, { status: 200 });
    }
    return handleApiRequest(request, env, env.RELAY_CONTROL, {
      waitUntil: (promise) => context.waitUntil(promise),
    });
  },

  scheduled(_controller, env, context) {
    context.waitUntil(sweepApi(env));
  },
} satisfies ExportedHandler<Env>;
