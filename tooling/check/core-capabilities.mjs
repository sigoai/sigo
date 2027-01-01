// The core capabilities of docs/client-capabilities.md, each with the tests that prove it on every
// client. A test is named by its file and by its title exactly as the source has it, with
// `${...}` where the title is a template. `proves` says what the test runs against, because a unit
// test with stubs is weaker evidence than a real core.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

export const CLIENTS = ["Web", "Mobile", "Desktop"];
export const CAPABILITY_DOC = "docs/client-capabilities.md";

const spec = (name, title) => ({
  file: `tooling/tests/${name}.spec.ts`,
  title,
  proves: "real core",
});
const mobile = (name, title) => ({
  file: `apps/mobile/src/${name}`,
  title,
  proves: "component or client with stubs",
});

export const CORE_CAPABILITIES = {
  "Inbox: see and answer what needs you": {
    Web: [
      spec(
        "web-inbox",
        "the sidebar shows an agent asking on another computer and opens its terminal",
      ),
      spec("web-inbox-claude", "the sidebar opens a Claude Code permission request in Chat"),
    ],
    Mobile: [
      mobile(
        "terminal-chat.test.tsx",
        "draws the conversation, its request card from the Inbox, and answers through Quick reply",
      ),
      mobile(
        "inbox/account-inbox-feed.test.ts",
        "follows every online computer, joins their entries, and filters to one",
      ),
    ],
    Desktop: [
      spec(
        "desktop-native-inbox",
        "DP-058: native desktop loads Inbox agent rows from local Host daemon, and opening one jumps to and focuses its pane @desktop-native",
      ),
      spec(
        "desktop-native-inbox-approvals",
        "Approve at the terminal of the agent runs what the agent asked for, and Decline does not",
      ),
    ],
  },
  "View a live terminal": {
    Web: [
      spec(
        "web-terminal",
        "shows history and new output with ${backend}, without touching the program",
      ),
    ],
    Mobile: [
      mobile(
        "terminal-observer.test.tsx",
        "waits for the native parser grid before writing the first replay",
      ),
      mobile(
        "terminal-observer-claim.test.tsx",
        "claims once on opening, before the first screen, and hides the screen until it has this device's size",
      ),
    ],
    Desktop: [
      spec(
        "desktop-native-local-terminal",
        "DP-018: managed Host daemon renders split panes natively, matches PTY probe size, gates hidden/idle renders, and joins threads on unmount",
      ),
    ],
  },
  "Take control and type, including CJK input": {
    Web: [
      spec(
        "web-terminal-input",
        "a click, a key and a paste take control, and the program gets the pane's size",
      ),
      spec(
        "web-terminal-input",
        "composed text is drawn at the cursor and typed once, when it is committed",
      ),
    ],
    Mobile: [
      mobile(
        "terminal-observer-input-surface.test.tsx",
        "keys go out at once after opening, and the first key takes control back from another device",
      ),
      mobile(
        "terminal-observer-input-surface.test.tsx",
        "IME text neither takes control nor is sent until it is committed, and then goes as it is (SIGO-721)",
      ),
    ],
    Desktop: [
      spec(
        "desktop-native-presence",
        "SIGO-1056: two-client Take control vs Observing contention enforces presize, stale-epoch rejection, and canonical Observing copy @desktop-native",
      ),
      spec(
        "desktop-native-ime-cjk",
        "delivers single-commit IME preedit with VT cursor candidate rect in PTY probe and real vim",
      ),
    ],
  },
  "Chat: read a conversation and reply": {
    Web: [
      spec("web-chat", "shows the history, follows the reply, and is complete after a reload"),
      spec("web-chat", "answers a permission request and a question with options, once each"),
    ],
    Mobile: [
      mobile(
        "terminal-chat.test.tsx",
        "draws the conversation, its request card from the Inbox, and answers through Quick reply",
      ),
    ],
    Desktop: [
      spec(
        "desktop-native-chat",
        "DP-079: native Chat view toggles < 100ms, streams transcript, copies text, routes hybrid permissions, handles ADR-0086 fallback states, and survives Host daemon restart",
      ),
    ],
  },
  "Review code changes": {
    Web: [
      spec(
        "web-files-changes",
        "lists what changed in the folder of the terminal, and follows new changes",
      ),
      spec(
        "web-files-changes",
        "the sheet shows every diff, refreshes the open one, and steps with the arrow keys",
      ),
    ],
    Mobile: [
      mobile(
        "terminal-changes.test.tsx",
        "shows the lines of every changed file under its name, and closes one with a tap",
      ),
    ],
    Desktop: [
      spec(
        "desktop-native-files",
        "Files entry points read the pane's own core and follow the disk @desktop-native",
      ),
      {
        file: "apps/desktop/src/files/DeskChanges.test.tsx",
        title: "the sheet lists every change and shows them one under the other",
        proves: "component with a stubbed daemon",
      },
    ],
  },
  "Recover from network loss, sleep, restart": {
    Web: [
      spec(
        "web-terminal-recovery",
        "after 15 s without a connection control returns, with the size the pane has now",
      ),
    ],
    Mobile: [
      mobile(
        "terminal-observer.test.tsx",
        "keeps the native parser and sends outage keys in order after a guarded resumed take",
      ),
      spec(
        "mobile-environment-recovery",
        "Host restart replaces the Secure channel and restores terminal streams",
      ),
    ],
    Desktop: [
      spec(
        "desktop-native-control-grace",
        "a reconnect inside the grace keeps control with zero size changes and zero input bytes",
      ),
      spec(
        "desktop-native-core-recovery",
        "DP-001 & DP-011: real isolated core sleep/wake, freeze/thaw recovery, input gating, and sanitized connection log",
      ),
    ],
  },
};

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether `source` runs a test with this title: not skipped, not a comment. */
export function runsTest(source, title) {
  // `describe.skip` and `describe.fixme` would hide the test without touching it.
  if (/^[ \t]*(?:test\.)?describe\.(?:skip|fixme)\(/m.test(source)) return false;
  return new RegExp(
    `^[ \\t]*(?:test|it)(?:\\.each\\([^\\n]*\\))?\\(\\s*(["'\`])${escape(title)}\\1`,
    "m",
  ).test(source);
}

/** The rows of the Core table: capability, then one status for each client. */
export function readCoreTable(doc) {
  const section = /^## Core$([\s\S]*?)(?=^## )/m.exec(doc)?.[1] ?? "";
  const rows = section
    .split("\n")
    .filter((line) => line.startsWith("|"))
    .map((line) =>
      line
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim()),
    );
  const [header = [], , ...body] = rows;
  return body.map(([capability, ...statuses]) => ({
    capability,
    statuses: Object.fromEntries(statuses.map((status, index) => [header[index + 1], status])),
  }));
}

const readFrom = (root) => (file) => {
  const path = resolve(root, file);
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
};

/** One line for each problem, naming the client and the capability. */
export function findCapabilityProblems({
  root = process.cwd(),
  read = readFrom(root),
  capabilities = CORE_CAPABILITIES,
} = {}) {
  const problems = [];
  const table = readCoreTable(read(CAPABILITY_DOC) ?? "");
  if (table.length === 0) problems.push(`${CAPABILITY_DOC} has no Core table.`);
  for (const name of Object.keys(capabilities))
    if (!table.some(({ capability }) => capability === name))
      problems.push(`"${name}" has tests but is not in the Core table of ${CAPABILITY_DOC}.`);
  for (const { capability, statuses } of table)
    for (const client of CLIENTS) {
      const at = `${client}, "${capability}"`;
      if (statuses[client] !== "Present")
        problems.push(`${at}: the list says ${statuses[client] ?? "nothing"}, not Present.`);
      const tests = capabilities[capability]?.[client] ?? [];
      if (tests.length === 0) problems.push(`${at}: no test is named.`);
      for (const { file, title } of tests) {
        const source = read(file);
        if (source === undefined) problems.push(`${at}: ${file} does not exist.`);
        else if (!runsTest(source, title))
          problems.push(`${at}: ${file} does not run a test named "${title}".`);
      }
    }
  return problems;
}
