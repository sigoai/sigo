import { expect, open, test } from "nsh/test";

test("a Bot row and New Bot open the routes that Rust built, and a Bot that needs its owner what waits", async () => {
  const opened: unknown[][] = [];
  const app = await open("./DeskSidebar.bots.fixture.tsx", {
    width: 264,
    height: 900,
    modules: {
      "sigo-native": {
        "SigoWebSurface.openTab": (...args: unknown[]) => {
          opened.push(args);
        },
      },
    },
  });

  await app.press("id:sidebar-row-bot:bot-iris");
  await app.press("id:sidebar-row-bot:bot-sentry");
  await app.press("id:sidebar-group-add-bots");
  expect(opened).toEqual([
    ["bot:bot-iris", "/computers/env-local/bots/bot-iris?conversation=waiting", "Iris"],
    ["bot:bot-sentry", "/computers/env-local/bots/bot-sentry", "Sentry on-call"],
    ["bot:new", "/computers/env-local/bots/new", "New Bot"],
  ]);
});

test("one thing moves in the row of a Bot that works: its dots, and a still mark at the end only with reduced motion", async () => {
  for (const reducedMotion of [false, true]) {
    const app = await open("./DeskSidebar.bots.fixture.tsx", {
      width: 264,
      height: 900,
      reducedMotion,
    });
    await app.waitFor("id:sidebar-mark-bot:bot-iris");
    expect(app.count("id:sidebar-mark-bot:bot-sentry")).toBe(reducedMotion ? 1 : 0);
  }
});
