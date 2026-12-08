import assert from "node:assert/strict";

import { test } from "vitest";

import { applySet, crossTicketCommits, isReleased, pickNext, reconcile } from "./pipeline.mjs";

test("crossTicketCommits flags commits referencing tickets outside the parent scope", () => {
  const state = { parent: "SIGO-216", tickets: [{ id: "SIGO-219" }] };
  const log = "abc fix: reply (SIGO-219)\ndef test: fixture (SIGO-211)\nghi docs: no ticket id";
  assert.deepEqual(crossTicketCommits(log, state), ["def test: fixture (SIGO-211)"]);
});

function issue(identifier, status, labels = ["ready-for-agent"]) {
  return {
    identifier,
    number: Number(identifier.split("-")[1]),
    status,
    description: "## Blocked by\nNone",
    labels: labels.map((name) => ({ name })),
  };
}

function children(...stages) {
  return {
    stages: stages.map((issues, index) => ({ stage: index + 1, issues })),
    unstaged: [],
  };
}

const options = { parent: "SIGO-900", base: "abc1234" };

test("initial reconcile defaults new tickets to pending on main and done tracker tickets to done", () => {
  const state = reconcile(
    null,
    children([issue("SIGO-901", "done"), issue("SIGO-902", "todo")]),
    options,
  );
  assert.equal(state.base, "abc1234");
  assert.deepEqual(
    state.tickets.map((ticket) => [ticket.id, ticket.status, ticket.line]),
    [
      ["SIGO-901", "done", "main"],
      ["SIGO-902", "pending", "main"],
    ],
  );
});

test("reconcile preserves orchestrator-set fields and keeps original base SHA", () => {
  let state = reconcile(null, children([issue("SIGO-901", "todo")]), options);
  state = applySet(state, "SIGO-901", ["line=docs", "session=local_abc", "status=running"]);
  const next = reconcile(state, children([issue("SIGO-901", "in_progress")]), {
    ...options,
    base: "def5678",
  });
  assert.equal(next.base, "abc1234");
  assert.deepEqual(
    [
      next.tickets[0].line,
      next.tickets[0].session,
      next.tickets[0].status,
      next.tickets[0].tracker,
    ],
    ["docs", "local_abc", "running", "in_progress"],
  );
});

test("tickets on the same line serialize until the preceding ticket is released", () => {
  let state = reconcile(
    null,
    children([issue("SIGO-901", "todo"), issue("SIGO-902", "todo")]),
    options,
  );
  assert.equal(isReleased(state, "SIGO-901"), true);
  assert.equal(isReleased(state, "SIGO-902"), false);
  assert.deepEqual(
    pickNext(state).picks.map((ticket) => ticket.id),
    ["SIGO-901"],
  );
  state = applySet(state, "SIGO-901", ["status=done"]);
  assert.equal(isReleased(state, "SIGO-902"), true);
});

test("distinct lines run in parallel within a stage while earlier stages remain a barrier", () => {
  let state = reconcile(
    null,
    children([issue("SIGO-901", "todo"), issue("SIGO-902", "todo")], [issue("SIGO-903", "todo")]),
    options,
  );
  state = applySet(state, "SIGO-902", ["line=docs"]);
  state = applySet(state, "SIGO-903", ["line=docs"]);
  assert.equal(isReleased(state, "SIGO-902"), true);
  assert.deepEqual(
    pickNext(state).picks.map((ticket) => ticket.id),
    ["SIGO-901", "SIGO-902"],
  );
  state = applySet(state, "SIGO-902", ["status=done"]);
  assert.equal(isReleased(state, "SIGO-903"), false, "stage 1 SIGO-901 is not yet released");
  state = applySet(state, "SIGO-901", ["status=review"]);
  assert.equal(isReleased(state, "SIGO-903"), true);
});

test("pickNext excludes running, untriaged, and blocked tickets with English waiting reasons", () => {
  let state = reconcile(
    null,
    children([
      issue("SIGO-901", "todo"),
      issue("SIGO-902", "todo", []),
      issue("SIGO-903", "blocked"),
    ]),
    options,
  );
  state = applySet(state, "SIGO-901", ["status=running"]);
  state = applySet(state, "SIGO-902", ["line=b"]);
  state = applySet(state, "SIGO-903", ["line=c"]);
  const { picks, waiting } = pickNext(state);
  assert.deepEqual(picks, []);
  assert.equal(waiting.length, 3);
  assert.match(waiting.join("\n"), /SIGO-901 in progress/);
  assert.match(waiting.join("\n"), /SIGO-902 needs triage/);
  assert.match(waiting.join("\n"), /SIGO-903 blocked/);
});

test("pickNext reports finished once every ticket is released", () => {
  let state = reconcile(
    null,
    children([issue("SIGO-901", "todo"), issue("SIGO-902", "todo")]),
    options,
  );
  state = applySet(state, "SIGO-901", ["status=done"]);
  state = applySet(state, "SIGO-902", ["status=skip", "note=manual QA"]);
  assert.equal(pickNext(state).finished, true);
});

test("applySet rejects unknown keys, invalid values, and unknown ticket IDs", () => {
  const state = reconcile(null, children([issue("SIGO-901", "todo")]), options);
  assert.throws(() => applySet(state, "SIGO-901", ["owner=x"]), /Cannot set owner/);
  assert.throws(() => applySet(state, "SIGO-901", ["status=finished"]), /status must be/);
  assert.throws(() => applySet(state, "SIGO-901", ["model=opus"]), /Cannot set model/);
  assert.throws(() => applySet(state, "SIGO-999", ["status=done"]), /SIGO-999 not found/);
});

test("locally skipped ticket no longer blocks the next stage after reconcile", () => {
  let state = reconcile(
    null,
    children([issue("SIGO-911", "done"), issue("SIGO-912", "todo")], [issue("SIGO-913", "todo")]),
    options,
  );
  assert.equal(state.tickets[2].verdict, "waiting");
  state = applySet(state, "SIGO-912", ["status=skip", "note=manual"]);
  state = reconcile(
    state,
    children([issue("SIGO-911", "done"), issue("SIGO-912", "todo")], [issue("SIGO-913", "todo")]),
    options,
  );
  assert.equal(state.tickets[2].verdict, "ready");
  assert.deepEqual(
    pickNext(state).picks.map((ticket) => ticket.id),
    ["SIGO-913"],
  );
});
