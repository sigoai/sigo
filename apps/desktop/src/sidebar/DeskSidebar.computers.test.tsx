import { expect, open, test } from "nsh/test";
import type { LayoutCommand } from "sigo-native";

const TARGET = { environmentId: "mini", coreId: "core-fixture" };

async function openComputers() {
  const calls: unknown[] = [];
  const app = await open("./DeskSidebar.computers.fixture.tsx", {
    width: 640,
    height: 900,
    platform: "macos",
    modules: {
      "sigo-native": {
        "SigoLayout.dispatch": (intent: LayoutCommand) => {
          calls.push(intent);
          return {};
        },
        "SigoInbox.endTerminal": (target: unknown) => {
          calls.push({ type: "end", target });
        },
        "SigoInbox.decideOperationApproval": (...args: unknown[]) => {
          calls.push(args);
          return "approved";
        },
      },
    },
  });
  return { app, calls };
}

test("a row acts on its own Computer, also while another one with the same IDs is in front", async () => {
  const { app, calls } = await openComputers();
  const space = "id:sidebar-row-space:mini:core-fixture:space-1";
  const agent = "id:sidebar-row-agent:terminal:mini:core-fixture:t1";
  const rename = async (row: string, name: string) => {
    await app.rightClick(row);
    await app.chooseMenuItem("Rename");
    await app.waitFor("id:sidebar-rename-input");
    await app.type("id:sidebar-rename-input", name);
    await app.keyboard.press("enter");
  };

  await rename(space, "Site");
  await rename(agent, "Fix it");
  await app.rightClick(space);
  await app.chooseMenuItem("Close Space");
  await app.waitUntil(() => calls.length === 3);
  expect(calls).toEqual([
    { type: "renameSpace", target: TARGET, spaceId: "space-1", name: "Site" },
    { type: "renameTerminal", target: TARGET, terminalId: "t1", name: "Fix it" },
    { type: "closeSpace", target: TARGET, spaceId: "space-1" },
  ]);

  await app.rightClick(agent);
  await app.chooseMenuItem("Delete…");
  await app.waitFor("Delete agent");
  await app.press("Delete agent");
  await app.waitUntil(() => calls.length === 4);
  expect(calls[3]).toEqual({
    type: "end",
    target: { kind: "terminal", ...TARGET, terminalId: "t1" },
  });
});

test("a request from outside a terminal has a row of its own and is answered there", async () => {
  const { app, calls } = await openComputers();
  const row = (id: string) => `id:sidebar-row-agent:approval:mini:${id}`;
  expect(app.shows(row("one"))).toBe(true);
  await app.press(row("two"));
  expect(app.menu()?.map((item) => item.label)).toEqual([
    "Restart Computer service",
    "From Mini, target This computer",
    "Approve",
    "Decline",
  ]);
  await app.chooseMenuItem("Approve");
  await app.waitUntil(() => calls.length === 1);
  expect(calls).toEqual([["mini", "two", "approve"]]);
});
