import process from "node:process";

import { expect, it } from "vitest";

import {
  buildTaskLabelIndex,
  DEFAULT_TASK_STATUSES,
  prepareTaskSearch,
  queryTasks,
  type QueryTasksOptions,
  type TaskRow,
} from "./contract.ts";

function task(id: string, overrides: Partial<TaskRow> = {}): TaskRow {
  return {
    id,
    number: 1,
    identifier: `PAY-${id}`,
    title: "Task",
    statusId: "status_planned",
    priority: "none",
    assignee: null,
    dueDate: null,
    labelIds: [],
    descriptionMarkdown: "",
    descriptionSource: "client",
    projectId: null,
    parentTaskId: null,
    subTaskOrderKey: null,
    manualOrderKey: "aV",
    createdBy: "acc-1",
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
    deletedBy: null,
    ...overrides,
  };
}

const label = { nameKey: "", mergedIntoId: null, deletedAt: null };
const labels = buildTaskLabelIndex([
  { ...label, id: "bug", name: "Bug" },
  { ...label, id: "defect", name: "Defect", mergedIntoId: "bug" },
  { ...label, id: "gone", name: "Webhook", deletedAt: 1 },
]);

const tasks = [
  task("1", { title: "Webhook retries", priority: "high" }),
  task("2", { title: "Keys", descriptionMarkdown: "For the webhook.", priority: "high" }),
  task("3", { title: "Unrelated", priority: "high", labelIds: ["gone"] }),
  task("4", { title: "Webhook is late", priority: "high", statusId: "status_accepted" }),
  task("5", { title: "Logs", priority: "high", statusId: "status_in_progress" }),
  task("6", { title: "Webhook page", priority: "low" }),
  task("7", { title: "Docs", descriptionMarkdown: "webhook", priority: "low" }),
  task("8", { title: "Webhook", deletedAt: 1 }),
  task("9", { title: "Slow", labelIds: ["defect"], priority: "low" }),
  task("10", { title: "Other", priority: "high", statusId: "status_canceled" }),
];

function search(
  text: string,
  options: Partial<QueryTasksOptions> = {},
  includeDescriptions = false,
) {
  const result = queryTasks({
    tasks,
    filters: { priorities: ["high"] },
    ...options,
    search: { text, labels, includeDescriptions },
  });
  return {
    found: result.groups.flatMap((group) => group.tasks.map(({ id }) => id)),
    groups: result.groups.map(({ statusId, count, viewCount }) => [statusId, count, viewCount]),
    total: `${String(result.totalCount)} / ${String(result.viewCount)}`,
    descriptions: result.descriptionCount,
    outside: result.outsideViewCount,
    result,
  };
}

it("counts what is found, what only descriptions hold, and what the View leaves out", () => {
  expect(search("webhook")).toMatchObject({
    found: ["1", "4"],
    groups: [
      ["status_planned", 1, 3],
      ["status_accepted", 1, 1],
    ],
    total: "2 / 6",
    descriptions: 1,
    outside: 1,
  });
});

it("adds descriptions in their own groups and keeps the other numbers", () => {
  expect(search("webhook", {}, true)).toMatchObject({
    found: ["1", "2", "4"],
    groups: [
      ["status_planned", 2, 3],
      ["status_accepted", 1, 1],
    ],
    total: "3 / 6",
    descriptions: 1,
    outside: 1,
  });
});

it("keeps every group that the View has Tasks in when empty groups are wanted", () => {
  const { groups } = search("webhook", { includeEmptyOpenGroups: true });
  expect(groups).toContainEqual(["status_in_progress", 0, 1]);
  expect(groups).toContainEqual(["status_canceled", 0, 1]);
  expect(groups).toContainEqual(["status_backlog", 0, 0]);
  // A closed group without any Task stays away, as it does without a search.
  expect(groups.map(([id]) => id)).not.toContain("status_duplicate");
});

it("counts the matches that each filter leaves out", () => {
  const outside = (filters: QueryTasksOptions["filters"]) => search("webhook", { filters }).outside;
  expect(outside({})).toBe(0);
  expect(outside({ statusIds: ["status_accepted"] })).toBe(2);
  expect(outside({ projectIds: ["p"] })).toBe(3);
  expect(
    search("webhook", {
      labelIndex: labels,
      filters: { labels: { any: ["bug"], all: [], none: [] } },
    }).outside,
  ).toBe(3);
});

it("finds a merged label by the name of the one it went into, and no deleted label", () => {
  const all = { filters: {} };
  expect(search("slow bug", all).found).toEqual(["9"]);
  expect(search("defect", all).found).toEqual([]);
  expect(search("9 bug", all).found).toEqual(["9"]);
});

it("follows a merge also when the labels are not resolved yet", () => {
  const raw = new Map(
    [
      { ...label, id: "bug", name: "Bug" },
      { ...label, id: "defect", name: "Defect", mergedIntoId: "bug" },
    ].map((entry) => [entry.id, entry]),
  );
  const count = (text: string) => queryTasks({ tasks, search: { text, labels: raw } }).totalCount;
  expect([count("defect"), count("bug")]).toEqual([0, 1]);
});

it("says where a Task matches", () => {
  const { result } = search("bug slow", { filters: {} });
  const [found] = result.groups.flatMap((group) => group.tasks);
  expect(found && result.matchOf(found)).toEqual({
    identifier: [],
    title: [{ start: 0, end: 4 }],
    labels: [{ labelId: "bug", ranges: [{ start: 0, end: 3 }] }],
    description: null,
  });
});

it("finds everything and counts nothing else without a word to search for", () => {
  for (const text of ["", "  "]) {
    const { result, total, descriptions, outside } = search(text);
    expect({ total, descriptions, outside }).toEqual({
      total: "6 / 6",
      descriptions: 0,
      outside: 0,
    });
    expect(result.groups.every(({ count, viewCount }) => count === viewCount)).toBe(true);
    expect(result.matchOf(task("1"))).toBeNull();
  }
});

const notes =
  "Investigate checkout latency and the retries in production, see `docs/cli.md`.\n\n" +
  "- \u4e0a\u4f20\u56fe\u7247\u5931\u8d25\u540e\uff0c\u961f\u5217\u4f1a\u91cd\u8bd5\uff08\u6700\u591a\u4e09\u6b21\uff09\u3002\u7528\u6237\u770b\u4e0d\u5230\u539f\u56e0\uff0c\u4e5f\u4e0d\u77e5\u9053\u4e0b\u4e00\u6b65\u3002 \u2026\u2026 \uff13 \ud83c\udf89 caf\u00e9\n";

it("searches 10,000 Tasks with long descriptions in <= 50ms", () => {
  // New rows each time, prepared as the page does between other work as soon as the field opens.
  const makeTasks = () =>
    Array.from({ length: 10_000 }, (_, index) =>
      task(String(index), {
        title: index % 10 === 0 ? "Telegram \u56fe\u7247 upload" : "Regular work item",
        statusId: DEFAULT_TASK_STATUSES[index % DEFAULT_TASK_STATUSES.length]?.id ?? "",
        labelIds: index % 3 === 0 ? ["bug"] : [],
        descriptionMarkdown: [String(index), ...Array.from({ length: 12 }, () => notes)]
          .join(" ")
          .slice(0, 1_500),
      }),
    );
  const queries = [
    ["telegram \u56fe\u7247", false],
    ["t", false],
    ["sigo-1475", false],
    ["bug \u539f\u56e0", true],
    ["nowhere", true],
  ] as const;
  // The best of some runs, as other work on this computer only ever adds to the time.
  const best = new Map<string, number>();
  const found = new Set<number>();
  for (let run = 0; run < 5; run += 1) {
    const many = makeTasks();
    for (const each of many) prepareTaskSearch(each);
    for (const [text, includeDescriptions] of queries) {
      const start = process.cpuUsage();
      const { totalCount } = queryTasks({
        tasks: many,
        list: { subTasks: "nested" },
        search: { text, labels, includeDescriptions },
      });
      const { user, system } = process.cpuUsage(start);
      best.set(text, Math.min(best.get(text) ?? Infinity, (user + system) / 1000));
      found.add(totalCount);
    }
  }
  // 1,000 titles, every title, 3,334 Tasks with the label whose description has the other word, or nothing.
  expect([...found].toSorted((a, b) => a - b)).toEqual([0, 1_000, 3_334, 10_000]);
  expect([...best].filter(([, ms]) => ms > 50)).toEqual([]);
});

it("searches 10,000 prepared Tasks in <= 50ms when each description has to be folded", () => {
  const description = `\u2460 ${"Investigate checkout latency and the retries in production. ".repeat(25)}`;
  let best = Infinity;
  for (let run = 0; run < 5; run += 1) {
    const many = Array.from({ length: 10_000 }, (_, index) =>
      task(String(index), { title: "Regular work item", descriptionMarkdown: description }),
    );
    for (const each of many) prepareTaskSearch(each);
    const start = process.cpuUsage();
    const { descriptionCount } = queryTasks({
      tasks: many,
      search: { text: "latency 1", labels, includeDescriptions: false },
    });
    const { user, system } = process.cpuUsage(start);
    best = Math.min(best, (user + system) / 1000);
    expect(descriptionCount).toBe(10_000);
  }
  expect(best).toBeLessThanOrEqual(50);
});

/** The least time of some runs in which `work` handles new rows, which keep nothing of an earlier run. */
function bestTime<Input>(prepare: () => Input, work: (input: Input) => void): number {
  let best = Infinity;
  for (let run = 0; run < 5; run += 1) {
    const input = prepare();
    const start = process.cpuUsage();
    work(input);
    const { user, system } = process.cpuUsage(start);
    best = Math.min(best, (user + system) / 1000);
  }
  return best;
}

it.each([
  ["a dot inside a word", "v1.2"],
  ["a dot at the end of a word", "nowhere."],
  ["dots at the start of a word", "..nowhere"],
  ["dots that are an ellipsis", "no...where"],
  ["many words", Array.from({ length: 50 }, (_, index) => `word${String(index)}`).join(" ")],
])("searches 10,000 Tasks for the first time after they are prepared in <= 50ms: %s", (_, text) => {
  const best = bestTime(
    () => {
      const many = Array.from({ length: 10_000 }, (__, index) =>
        task(String(index), {
          title: index % 10 === 0 ? "Telegram \u56fe\u7247 upload" : "Regular work item",
          descriptionMarkdown: `${String(index)} ${notes.repeat(12)}`.slice(0, 1_500),
        }),
      );
      for (const each of many) prepareTaskSearch(each);
      return many;
    },
    (many) => {
      const { totalCount, descriptionCount } = queryTasks({
        tasks: many,
        search: { text, labels },
      });
      expect([totalCount, descriptionCount]).toEqual([0, 0]);
    },
  );
  expect(best).toBeLessThanOrEqual(50);
});

it.each([
  ["hardly changes", ""],
  ["changes", "\u2460 "],
])("says where 40 Tasks match in <= 50ms, with long descriptions that folding %s", (_, start) => {
  const best = bestTime(
    () => {
      const many = Array.from({ length: 40 }, (__, index) =>
        task(String(index), {
          descriptionMarkdown: `${start}needle ${notes.repeat(1_000).slice(0, 100_000)}`,
        }),
      );
      const search = { text: "needle", labels, includeDescriptions: true };
      return { many, result: queryTasks({ tasks: many, search }) };
    },
    ({ many, result }) => {
      for (const each of many) expect(result.matchOf(each)?.description).not.toBeNull();
    },
  );
  expect(best).toBeLessThanOrEqual(50);
});
