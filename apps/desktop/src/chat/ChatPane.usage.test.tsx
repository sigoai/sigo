import { expect, open, test } from "nsh/test";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Friday 11 December 2026, 1:00 PM where the test runs: the card shows local times. */
const NOW = new Date(2026, 11, 11, 13, 0).getTime();
const RING = "id:chat-usage-ring";

interface Window {
  readonly kind: string;
  readonly label: string | null;
  readonly usedPercent: number;
  readonly resetsAtMs: number | null;
}

const session = (usedPercent: number, resetsAtMs: number | null = NOW + 160 * MINUTE): Window => ({
  kind: "session",
  label: null,
  usedPercent,
  resetsAtMs,
});
const weekly = (usedPercent: number): Window => ({
  kind: "weekly",
  label: null,
  usedPercent,
  resetsAtMs: NOW + 68 * HOUR,
});

function report(agent: string, ...windows: readonly Window[]): string {
  return JSON.stringify({ agent, reportedAtMs: NOW - 2 * MINUTE, windows });
}

function snapshot(version: number, agent: string | null): string {
  return JSON.stringify({
    version,
    status: "connected",
    agentName: "Claude Code",
    limitsAgent: agent,
    composerState: "ready",
    rows: [{ id: "a1", kind: "message", role: "assistant", text: "Looking at it now" }],
  });
}

/** Opens Chat over a Host whose limits the test controls, on a clock that the test moves. */
async function openChat(
  agent: string | null,
  limits: () => string | Promise<string>,
  next: () => string = () => "",
) {
  const reads: unknown[] = [];
  const app = await open("./ChatPane.usage.fixture.tsx", {
    platform: "macos",
    width: 900,
    height: 800,
    clock: { time: NOW },
    modules: {
      "sigo-native": {
        "SigoChat.open": "chat-1",
        "SigoChat.snapshot": snapshot(1, agent),
        "SigoChat.nextSnapshot": next,
        "SigoChat.readAgentLimits": (id: unknown) => {
          reads.push(id);
          return limits();
        },
      },
    },
  });
  await app.waitFor("Looking at it now");
  return { app, reads };
}

test("the usage ring names both windows, and hovering it shows a card with each", async () => {
  const { app, reads } = await openChat("claude-code", () =>
    report("claude-code", session(34), weekly(12)),
  );
  await app.waitFor("Usage: 5-hour 34%, weekly 12%");
  expect(reads).toEqual(["chat-1"]);
  expect(app.shows("5-hour limit")).toBe(false);

  await app.hover(RING);
  await app.waitFor("5-hour limit");
  expect(app.shows("Updated 2 min ago")).toBe(true);
  expect(app.shows("34%")).toBe(true);
  expect(app.shows("Resets 3:40 PM")).toBe(true);
  expect(app.shows("Weekly limit")).toBe(true);
  expect(app.shows("12%")).toBe(true);
  expect(app.shows("Resets Mon, 9:00 AM")).toBe(true);
});

test("the keyboard on the usage ring opens its card, and Escape closes it", async () => {
  const { app } = await openChat("claude-code", () => report("claude-code", session(34)));
  await app.waitFor("Usage: 5-hour 34%");
  for (let tabs = 0; tabs < 12 && !app.shows("5-hour limit"); tabs += 1) {
    await app.keyboard.press("Tab");
  }
  expect(app.shows("5-hour limit")).toBe(true);
  await app.keyboard.press("Escape");
  await app.wait(500);
  expect(app.shows("5-hour limit")).toBe(false);
});

test("usage that reached its limit is drawn in the danger color", async () => {
  const { app } = await openChat("claude-code", () =>
    report("claude-code", session(99.6), weekly(100)),
  );
  // Rounded down: only a limit that is used up reads 100%.
  await app.waitFor("Usage: 5-hour 99%, weekly 100%");
  await app.hover(RING);
  await app.waitFor("Weekly limit");
  const color = (name: string) => app.viewStyle(`id:chat-usage-bar-${name}`)?.backgroundColor;
  expect(["#dc2626ff", "#f87171ff"]).toContain(color("weekly")?.toLowerCase());
  expect(color("5-hour") === color("weekly")).toBe(false);
});

test("an agent that reported nothing has no usage ring", async () => {
  const { app, reads } = await openChat("codex", () => "null");
  await app.wait(1000);
  expect(reads.length).toBe(1);
  expect(app.shows(RING)).toBe(false);
});

test("a failed usage read shows no ring, and the next minute's report does", async () => {
  let online = false;
  const { app } = await openChat("codex", () =>
    online ? report("codex", session(50)) : Promise.reject(new Error("Computer is offline")),
  );
  await app.wait(1000);
  expect(app.shows(RING)).toBe(false);
  online = true;
  await app.wait(MINUTE);
  expect(app.shows("Usage: 5-hour 50%")).toBe(true);
});

test("usage of an agent without a source of limits is never read", async () => {
  const { app, reads } = await openChat(null, () => report("claude-code", session(34)));
  await app.wait(2 * MINUTE);
  expect(reads).toEqual([]);
  expect(app.shows(RING)).toBe(false);
});

test("a usage window past its reset counts as unused without a new report", async () => {
  const { app } = await openChat("antigravity", () =>
    report("antigravity", session(100, NOW + 90_000), weekly(12)),
  );
  await app.waitFor("Usage: 5-hour 100%, weekly 12%");
  await app.wait(2 * MINUTE);
  expect(app.shows("Usage: 5-hour 0%, weekly 12%")).toBe(true);
});

test("a hidden Chat stops reading usage, and reads again when it shows", async () => {
  const { app, reads } = await openChat("claude-code", () => report("claude-code", session(34)));
  await app.wait(2 * MINUTE + 1000);
  expect(reads.length).toBe(3);

  await app.press("Switch view");
  await app.wait(5 * MINUTE);
  expect(reads.length).toBe(3);

  await app.press("Switch view");
  await app.wait(1000);
  expect(reads.length).toBe(4);
});

test("a window that is out of sight stops reading usage", async () => {
  const { app, reads } = await openChat("claude-code", () => report("claude-code", session(34)));
  await app.wait(1000);
  expect(reads.length).toBe(1);
  await app.setLifecycle("background");
  await app.wait(5 * MINUTE);
  expect(reads.length).toBe(1);
  await app.setLifecycle("active");
  await app.wait(1000);
  expect(reads.length).toBe(2);
});

test("Antigravity usage is read once each time Chat opens", async () => {
  const { app, reads } = await openChat("antigravity", () => report("antigravity", session(34)));
  await app.wait(5 * MINUTE);
  await app.setLifecycle("background");
  await app.setLifecycle("active");
  await app.wait(MINUTE);
  expect(reads.length).toBe(1);

  await app.press("Switch view");
  await app.wait(1000);
  await app.press("Switch view");
  await app.wait(5 * MINUTE);
  expect(reads.length).toBe(2);
});

test("a reconnect while Chat is open does not read Antigravity usage again", async () => {
  const next = [snapshot(2, null), snapshot(3, "antigravity")];
  const { app, reads } = await openChat(
    "antigravity",
    () => report("antigravity", session(34)),
    () => next.shift() ?? "",
  );
  await app.waitFor("Usage: 5-hour 34%");
  await app.wait(1000);
  expect(next).toEqual([]);
  expect(reads.length).toBe(1);
});
