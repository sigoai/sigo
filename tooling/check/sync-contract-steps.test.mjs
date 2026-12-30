import { describe, expect, test } from "vitest";

import { checkSyncSteps } from "./sync-contract-steps.mjs";

const string = { type: "string" };
const object = (...fields) => ({
  type: "object",
  properties: Object.fromEntries(fields.map((name) => [name, string])),
  required: fields,
});

function contract(version, title) {
  return {
    version,
    events: { caught_up: object("type") },
    collections: { tasks: object("id", title), labels: object("id") },
    mutations: { "tasks.create": { input: object(title), result: object("id", title) } },
    rpc: { pull: { input: object("since"), result: object("mode") } },
  };
}

const step = () => ({
  from: 2,
  collections: {
    tasks: {
      toOlder: ({ id, title }) => ({ id, name: title }),
      examples: [{ id: "1", title: "A" }],
    },
  },
  mutations: {
    "tasks.create": {
      toNewer: ({ name }) => ({ title: name }),
      resultToOlder: ({ id, title }) => ({ id, name: title }),
      examples: [{ payload: { name: "A" }, result: { id: "1", title: "A" } }],
    },
  },
});

function check(options = {}) {
  const contracts = { 2: contract(2, "name"), 3: contract(3, "title"), ...options.contracts };
  return checkSyncSteps({
    version: 3,
    oldest: 2,
    steps: [step()],
    contractOf: (version) => contracts[version],
    desktop: { version: "0.1.35", contract: 2 },
    ...options,
  });
}

describe("the versions the Service serves", () => {
  test("pass when a step converts every breaking change", () => {
    expect(check()).toEqual([]);
  });

  test("include the one of the published Desktop", () => {
    expect(check({ oldest: 3, steps: [] })).toEqual([
      "Desktop 0.1.35 speaks v2, but the Service would only serve v3 and newer.",
    ]);
    expect(check({ oldest: 3, steps: [], desktop: { version: "0.1.36", contract: 3 } })).toEqual(
      [],
    );
  });

  test("have a step each, in order", () => {
    expect(check({ steps: [] })).toEqual([
      "WORKSPACE_SYNC_STEPS must have one step from each of [2], not [].",
    ]);
    expect(check({ oldest: 3 })).toHaveLength(2);
  });

  test("fail when a breaking change has no conversion", () => {
    expect(check({ steps: [{ ...step(), collections: {}, mutations: {} }] })).toEqual([
      "The step from v2 does not convert collections.tasks.",
      "The step from v2 does not convert mutations.tasks.create.",
    ]);
  });

  test("fail when a conversion returns the wrong shape", () => {
    const wrong = step();
    wrong.collections.tasks.toOlder = (row) => row;
    wrong.mutations["tasks.create"].toNewer = (payload) => payload;
    expect(check({ steps: [wrong] })).toEqual([
      "The step from v2 collection tasks, example 0: toOlder returns no row of v2.",
      "The step from v2 mutation tasks.create, example 0: toNewer returns no input of v3.",
    ]);
  });

  test("follow a collection that the newer version renamed", () => {
    const next = contract(3, "title");
    next.collections = { items: next.collections.tasks, labels: next.collections.labels };
    const renamed = (olderName) => {
      const { tasks } = step().collections;
      return { ...step(), collections: { items: { ...tasks, olderName } } };
    };
    const contracts = { 3: next };
    expect(check({ contracts, steps: [renamed("tasks")] })).toEqual([]);
    expect(check({ contracts, steps: [renamed(undefined)] })).toEqual([
      "The step from v2 does not convert collections.tasks.",
      "The step from v2 names collection items, which v2 does not have.",
    ]);
  });

  test("allow a row that the older version cannot show", () => {
    const hiding = step();
    hiding.collections.tasks.toOlder = () => null;
    expect(check({ steps: [hiding] })).toEqual([]);
  });

  test("protects the Task query result across versions and checks a supplied conversion", () => {
    const name = "tasks.getContext";
    const old = contract(2, "name");
    const next = contract(3, "title");
    old.queries = { [name]: object("name") };
    next.queries = { [name]: object("title") };
    const contracts = { 2: old, 3: next };
    expect(check({ contracts })).toEqual([
      "The step from v2 does not convert queries.tasks.getContext.",
    ]);
    const convert = step();
    convert.queries = {
      [name]: { resultToOlder: ({ title }) => ({ name: title }), examples: [{ title: "A" }] },
    };
    expect(check({ contracts, steps: [convert] })).toEqual([]);
    convert.queries[name].resultToOlder = (result) => result;
    expect(check({ contracts, steps: [convert] })).toEqual([
      "The step from v2 query tasks.getContext, example 0: resultToOlder returns no result of v2.",
    ]);
    next.queries[name] = object("name");
    next.queries[name].properties.summary = string;
    expect(check({ contracts })).toEqual([]);
  });

  test("fail when the envelope breaks, which every message depends on", () => {
    const next = contract(3, "title");
    next.rpc.pull.result = object("kind");
    expect(check({ contracts: { 3: next } })).toEqual([
      "v3 breaks rpc.pull, which no step can convert. Change it additively.",
    ]);
  });

  test("keep a mutation of Guests open to Guests", () => {
    const old = contract(2, "name");
    old.mutations["tasks.create"].minimumRole = "guest";
    expect(check({ contracts: { 2: old } })[0]).toContain("open to Guests");
  });
});
