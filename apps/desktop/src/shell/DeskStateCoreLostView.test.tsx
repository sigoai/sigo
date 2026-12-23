import { expect, open, test } from "nsh/test";
import type { CoreLogEntryVm } from "sigo-native";

const FAILED: CoreLogEntryVm = {
  atMs: new Date(2026, 11, 22, 14, 3, 7).getTime(),
  kind: "unreachable",
  detail: "~/.local/state/herdr/core.sock",
  scope: "local_core",
  stage: "connect",
  code: "connect_failed",
  durationMs: 12,
  attempt: 3,
  generation: null,
  outcome: "failed",
};
const CONNECTED: CoreLogEntryVm = {
  ...FAILED,
  atMs: new Date(2026, 11, 22, 9, 0, 5).getTime(),
  kind: "connected",
  scope: "companion",
  stage: "rpc",
  code: "ok",
  durationMs: null,
  attempt: null,
  outcome: "recovered",
};

/** Opens the shell with the core lost over a native side whose log the test controls. */
async function openCoreLost(read: () => unknown, phase = "warning") {
  let reads = 0;
  const app = await open("./DeskStateCoreLost.fixture.tsx", {
    width: 1440,
    height: 900,
    platform: "macos",
    storage: { sigo_fixture_state: JSON.stringify({ phase }) },
    modules: {
      "sigo-native": {
        "SigoComputer.coreLog": () => {
          reads += 1;
          return read();
        },
      },
    },
  });
  return { app, reads: () => reads };
}

const LINK = "id:desktop-core-lost-view-log";
const DIALOG = "id:desktop-core-log-dialog";

test("the warning card ends with core guidance, and the log is read only when it opens", async () => {
  const { app, reads } = await openCoreLost(() => [CONNECTED, FAILED]);
  await app.waitFor("id:desktop-core-lost-warning");
  await app.waitFor(
    "Terminals run inside the core. If the core process itself has stopped, first check in a terminal with hc ls whether the terminal is still running.",
  );
  expect(app.shows("View connection log")).toBe(true);
  expect(reads()).toBe(0);

  await app.press(LINK);
  await app.waitFor("id:desktop-core-log-entry-0");
  expect(reads()).toBe(1);
  expect(
    app.texts().filter((text) => /Local core|Computer connection ·|^\d\d:\d\d:\d\d$/.test(text)),
  ).toEqual([
    "14:03:07",
    "Local core · Connect · Connection failed · Failed · 12 ms · Retry #3",
    "09:00:05",
    "Computer connection · RPC · Recovered",
  ]);

  await app.press("label:Close");
  expect(app.shows(DIALOG)).toBe(false);
  await app.press(LINK);
  await app.waitFor("id:desktop-core-log-entry-0");
  expect(reads()).toBe(2);
});

test("an empty log says so", async () => {
  const { app } = await openCoreLost(() => []);
  await app.press(LINK);
  await app.waitFor("No entries yet.");
});

test("a log that cannot be read says so and can be tried again", async () => {
  let fail = true;
  const { app, reads } = await openCoreLost(() => {
    if (fail) throw new Error("local environment not connected");
    return [FAILED];
  });
  await app.press(LINK);
  await app.waitFor("Could not read connection log.");
  expect(app.shows("No entries yet.")).toBe(false);

  fail = false;
  await app.press("Try again");
  await app.waitFor("id:desktop-core-log-entry-0");
  expect(app.shows("Could not read connection log.")).toBe(false);
  expect(reads()).toBe(2);
});

test("a reconnect in progress shows no footer", async () => {
  const { app } = await openCoreLost(() => [], "reconnecting");
  await app.waitFor("id:desktop-core-reconnecting");
  expect(app.shows(LINK)).toBe(false);
});
