import { expect, test } from "@playwright/test";

import {
  CREATE_MANY_TASKS_MUTATION,
  CREATE_TASK_VIEW_MUTATION,
  DEFAULT_TASK_VIEW_DEFINITION,
  DELETE_MANY_TASKS_MUTATION,
} from "../../contexts/tasks/src/contract.ts";
import { startProjectAcceptance } from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";
import { taskViewTab } from "./task-toolbar.ts";

// The states of Find in view on the DeskTaskList board, with the Tasks that the board draws and what it finds in them.

const LABELS = {
  Accessibility: "orange",
  Bug: "red",
  Bugs: "yellow",
  Checkout: "blue",
  Copy: "orange",
  Feature: "violet",
  Improvement: "blue",
  Infra: "violet",
  Payouts: "green",
  Refund: "green",
  Safari: "teal",
  "Tech debt": "gray",
  Triage: "gray",
};

const TASKS: readonly (readonly [
  number: number,
  status: string,
  title: string,
  priority: string,
  labels?: string,
  description?: string,
])[] = [
  [
    26,
    "status_duplicate",
    "Refund fails when two cards paid",
    "medium",
    "Bug,Triage",
    "When two cards paid for one order, the second refund is taken from the next payout.",
  ],
  [27, "status_accepted", "Archive the 2024 invoices", "low"],
  [
    28,
    "status_accepted",
    "Receipts arrive twice after a webhook retry",
    "medium",
    "Bugs,Infra,Tech debt,Triage",
  ],
  [29, "status_accepted", "Pay button text wraps in German", "medium", "Bugs,Copy,Triage"],
  [
    30,
    "status_accepted",
    "Download the payout report by month",
    "medium",
    "Feature,Copy,Payouts,Triage",
  ],
  [33, "status_accepted", "Reproduce the reports on Safari 16 and 17", "high", "Bug,Safari,Triage"],
  [
    36,
    "status_in_review",
    "Retry webhook deliveries with backoff",
    "urgent",
    "Improvement,Infra",
    "Tell the merchant as soon as a payout fails at the bank, and again an hour later.",
  ],
  [38, "status_changes_requested", "Update pricing copy", "medium", "Copy"],
  [
    39,
    "status_in_progress",
    "Refund flow for partial captures",
    "high",
    "Feature,Checkout,Payouts,Refund",
  ],
  [40, "status_in_progress", "Safari checkout fixes", "high", "Bug,Checkout,Safari"],
  [41, "status_in_review", "Fix Safari pay click", "high", "Bug,Safari"],
  [
    42,
    "status_planned",
    "Remove the legacy coupon table",
    "low",
    "",
    "The table is empty and no payout has used it since March.",
  ],
  [43, "staging", "Move invoices to the new PDF renderer", "high", "Infra"],
  [44, "status_planned", "Reconcile failed payouts", "medium", "Bug,Payouts"],
  [45, "next", "Safari 16 Apple Pay sheet fallback", "medium", "Bug,Safari"],
  [46, "next", "Apple Pay on web checkout", "high", "Feature,Checkout"],
  [48, "status_backlog", "Saved cards for returning customers", "none"],
  [49, "status_backlog", "Audit payout CSV export", "low", "Payouts"],
  [59, "status_accepted", "Refund a whole order", "high", "Feature,Payouts,Refund,Triage"],
  [
    73,
    "staging",
    "Rotate webhook signing secrets",
    "high",
    "",
    "Each provider signs its events with a key of its own.",
  ],
  [74, "staging", "Send payout receipts in the merchant\u2019s language", "medium"],
  [75, "staging", "Show 3-D Secure errors next to the card field", "medium"],
];

const TEXTS = [
  ["find", ""],
  ["find-results", "payout"],
  ["find-descriptions", "payout"],
  ["find-only-descriptions", "provider secret"],
  ["find-number", "45 safari"],
  ["find-none", "stripe"],
  ["find-elsewhere", "payout"],
] as const;

/** How many Tasks are shown, and what the line below the toolbar offers. A Kanban folds its finished columns. */
const EXPECTED: Record<
  "List" | "Kanban",
  Record<(typeof TEXTS)[number][0], readonly [count: number | undefined, line: string[]]>
> = {
  List: {
    find: [undefined, []],
    "find-results": [6, ["3 more in descriptions"]],
    "find-descriptions": [9, []],
    "find-only-descriptions": [1, []],
    "find-number": [1, []],
    "find-none": [0, ["Search all Workspaces"]],
    "find-elsewhere": [1, ["1 more in descriptions", "5 more in All tasks"]],
  },
  Kanban: {
    find: [undefined, []],
    "find-results": [4, ["3 more in descriptions"]],
    "find-descriptions": [6, []],
    "find-only-descriptions": [1, []],
    "find-number": [1, []],
    "find-none": [0, ["Search all Workspaces"]],
    "find-elsewhere": [1, ["1 more in descriptions", "5 more in All tasks"]],
  },
};

test("Find in view shows what the board of the Task list draws", async ({ browser }) => {
  test.setTimeout(process.env.SIGO_DESIGN_SHOTS ? 600_000 : 120_000);
  const fixture = await startProjectAcceptance(browser);
  try {
    const mutate = (type: string, payload: Record<string, unknown>) =>
      fixture.client.mutate({ type, payload, mutationId: crypto.randomUUID() });
    for (const [name, color] of Object.entries(LABELS))
      await mutate("taskLabels.create", { id: name, name, color: `label-${color}` });
    await mutate("taskStatuses.create", {
      id: "next",
      name: "Next up",
      category: "unstarted",
      color: "label-teal",
      position: 1,
    });
    await mutate("taskStatuses.create", {
      id: "staging",
      name: "Staging",
      category: "started",
      color: "label-violet",
      position: 3,
    });
    // The board gives its Tasks numbers with gaps. The service limits how often one person writes, so they come at once.
    const byNumber = new Map(TASKS.map((task) => [task[0], task]));
    const numbers = Array.from({ length: Math.max(...byNumber.keys()) }, (_, index) => index + 1);
    await mutate(CREATE_MANY_TASKS_MUTATION, {
      tasks: numbers.map((number) => {
        const [, statusId, title, priority, labels, description] = byNumber.get(number) ?? [];
        return {
          id: `t-${String(number)}`,
          title: title ?? `Gap ${String(number)}`,
          ...(statusId && { statusId, priority }),
          labelIds: labels?.split(",").filter(Boolean) ?? [],
          descriptionSource: "markdown",
          descriptionMarkdown: description ?? "",
        };
      }),
    });
    await mutate(DELETE_MANY_TASKS_MUTATION, {
      ids: numbers.filter((number) => !byNumber.has(number)).map((number) => `t-${String(number)}`),
    });
    const filters = { labels: { any: ["Bug"], all: [], none: [] } };
    for (const [id, name, definition] of [
      ["bugs", "Open bugs", { filters }],
      ["board", "Board", { layout: "kanban" }],
      ["bug-board", "Bug board", { layout: "kanban", filters }],
    ] as const)
      await mutate(CREATE_TASK_VIEW_MUTATION, {
        id,
        name,
        visibility: "workspace",
        definition: { ...DEFAULT_TASK_VIEW_DEFINITION, ...definition },
        sortKey: id,
      });

    const page = await fixture.openMember();
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    const field = page.getByRole("searchbox", { name: "Find in view" });
    const found = page.locator('[data-slot="task-row"], [data-task-board-card]');
    const line = page.getByRole("button", { name: /^(?:\d+ more in|Search all)/ });

    for (const layout of ["List", "Kanban"] as const) {
      for (const [state, text] of TEXTS) {
        const elsewhere = state === "find-elsewhere";
        const view =
          layout === "List"
            ? elsewhere
              ? "Open bugs"
              : "All tasks"
            : elsewhere
              ? "Bug board"
              : "Board";
        await taskViewTab(page, view).click();
        await page.keyboard.press("ControlOrMeta+f");
        await field.fill(text);
        if (state === "find-descriptions")
          await page.getByRole("button", { name: "3 more in descriptions" }).click();
        await expect(field).toHaveValue(text);
        await expect(page).toHaveURL(text ? /[?&]find=/ : /^(?!.*find=)/);
        const [count, more] = EXPECTED[layout][state];
        if (count !== undefined) await expect(found).toHaveCount(count);
        await expect(line).toHaveText(more);
        await field.focus();
        await captureProjectDesign(
          page,
          "web",
          "DeskTaskList",
          { state: layout === "List" ? state : state.replace("find", "find-board") },
          ["wide", "narrow", "small"],
        );
        await field.press("Escape");
      }
    }
  } finally {
    await fixture.dispose();
  }
});
