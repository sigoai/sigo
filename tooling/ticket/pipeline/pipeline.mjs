// Pure pipeline-state helpers: reconcile tracker plan with local state, release lines,
// parse `set` pairs, and render the status table. No filesystem or tracker I/O (see state.mjs).
import { buildPlan } from "./plan.mjs";

/** Local orchestrator statuses; `done` / `review` / `skip` count as released. */
export const STATUSES = ["pending", "running", "done", "review", "skip", "blocked"];
const RELEASED = new Set(["done", "review", "skip"]);
const SETTABLE = new Set(["status", "line", "session", "commit", "note"]);

/** Lists commits whose subjects reference ticket IDs outside the parent and its child tickets. */
export function crossTicketCommits(log, state) {
  const own = new Set([state.parent, ...state.tickets.map((ticket) => ticket.id)]);
  return log.split("\n").filter((line) => {
    const ids = line.match(/\bSIGO-\d+\b/g) ?? [];
    return ids.some((id) => !own.has(id));
  });
}

/**
 * Refreshes local pipeline state from the latest tracker plan: new tickets append as pending,
 * existing tickets retain orchestrator-assigned fields while updating stage/tracker/verdict.
 * Tickets already done/cancelled in tracker become done locally.
 * Locally skipped tickets no longer block later stages; re-run `plan` after `set ... status=skip`.
 */
export function reconcile(previous, children, { parent, base, resolved = [] }) {
  const skipped = (previous?.tickets ?? [])
    .filter((ticket) => ticket.status === "skip")
    .map((ticket) => ticket.id);
  const plan = buildPlan(children, { resolved, skipped });
  const known = new Map((previous?.tickets ?? []).map((ticket) => [ticket.id, ticket]));
  const tickets = plan.rows.map((row) => {
    const prior = known.get(row.identifier);
    const ticket = prior
      ? structuredClone(prior)
      : {
          id: row.identifier,
          status: "pending",
          line: "main",
          session: "",
          commit: "",
          note: "",
        };
    ticket.stage = row.stage;
    ticket.tracker = row.status;
    ticket.verdict = row.verdict;
    ticket.plan = row.notes;
    if (row.verdict === "done" && !RELEASED.has(ticket.status)) ticket.status = "done";
    return ticket;
  });
  return {
    parent,
    base: previous?.base ?? base,
    resolved: [...new Set([...(previous?.resolved ?? []), ...resolved])],
    tickets,
  };
}

function released(ticket) {
  return RELEASED.has(ticket.status);
}

/**
 * Checks whether prerequisites for `id` have been released locally: every preceding ticket on
 * the same line and every ticket in an earlier stage has status done / review / skip.
 */
export function isReleased(state, id) {
  const index = state.tickets.findIndex((ticket) => ticket.id === id);
  if (index === -1) throw new Error(`Ticket ${id} not found in pipeline state`);
  const target = state.tickets[index];
  return state.tickets.slice(0, index).every((ticket) => {
    if (released(ticket)) return true;
    const earlierStage =
      ticket.stage != null && (target.stage == null || ticket.stage < target.stage);
    return ticket.line !== target.line && !earlierStage;
  });
}

/** Picks the next startable ticket per line (tracker verdict must be ready and prerequisites released). */
export function pickNext(state) {
  const lines = [...new Set(state.tickets.map((ticket) => ticket.line))];
  const picks = [];
  const waiting = [];
  for (const line of lines) {
    const ticket = state.tickets.find((item) => item.line === line && !released(item));
    if (!ticket) continue;
    if (ticket.status === "running") {
      waiting.push(`${ticket.id} in progress`);
    } else if (ticket.status === "blocked" || ticket.verdict === "blocked") {
      waiting.push(`${ticket.id} blocked: ${ticket.note || ticket.plan || "see ticket"}`);
    } else if (ticket.verdict === "triage") {
      waiting.push(`${ticket.id} needs triage`);
    } else if (!isReleased(state, ticket.id) || ticket.verdict !== "ready") {
      waiting.push(`${ticket.id} waiting: ${ticket.plan || "prerequisites not released"}`);
    } else {
      picks.push(ticket);
    }
  }
  const finished = state.tickets.every(released);
  return { picks, waiting, finished };
}

/** Parses `key=value` assignments and updates a ticket entry; throws on unknown key or invalid value. */
export function applySet(state, id, pairs) {
  const ticket = state.tickets.find((item) => item.id === id);
  if (!ticket) throw new Error(`Ticket ${id} not found in pipeline state`);
  for (const pair of pairs) {
    const eq = pair.indexOf("=");
    if (eq <= 0) throw new Error(`Argument must be key=value: ${pair}`);
    const key = pair.slice(0, eq);
    const value = pair.slice(eq + 1);
    if (!SETTABLE.has(key)) {
      throw new Error(`Cannot set ${key}; allowed keys: ${[...SETTABLE].join(", ")}`);
    }
    if (key === "status" && !STATUSES.includes(value)) {
      throw new Error(`status must be one of: ${STATUSES.join(" / ")}`);
    }
    if (key === "line" && !/^[a-z0-9-]+$/.test(value)) {
      throw new Error("line must use lowercase letters, digits, and hyphens only");
    }
    ticket[key] = value;
  }
  return state;
}

/** Renders the pipeline status table: 3 header lines (parent, base, state file) followed by ticket rows. */
export function renderTable(state, file) {
  const lines = [`Parent ${state.parent}`, `Base   ${state.base}`, `State  ${file}`, ""];
  lines.push(" #  Stage  Ticket     Line    Local     Tracker      Verdict  Notes");
  state.tickets.forEach((ticket, index) => {
    const stage = ticket.stage == null ? "-" : `s${ticket.stage}`;
    const note = [
      ticket.commit && `commit ${ticket.commit}`,
      ticket.session && `session ${ticket.session}`,
    ]
      .concat(ticket.note || ticket.plan || [])
      .filter(Boolean)
      .join("; ");
    lines.push(
      [
        String(index + 1).padStart(2),
        stage.padEnd(5),
        ticket.id.padEnd(9),
        ticket.line.padEnd(6),
        ticket.status.padEnd(8),
        String(ticket.tracker).padEnd(11),
        String(ticket.verdict).padEnd(7),
        note || "-",
      ].join("  "),
    );
  });
  return `${lines.join("\n")}\n`;
}
