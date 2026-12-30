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
    ["bot:bot-iris", "/?bot=bot-iris&env=env-local&conversation=waiting", "Iris"],
    ["bot:bot-sentry", "/?bot=bot-sentry&env=env-local", "Sentry on-call"],
    ["bot:new", "/?bot=new&env=env-local", "New Bot"],
  ]);
});
