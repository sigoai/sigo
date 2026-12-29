import { expect, open, test } from "nsh/test";

test("a Bot row and New Bot open the routes that Rust built", async () => {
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
  await app.press("id:sidebar-group-add-bots");
  expect(opened).toEqual([
    ["bot:bot-iris", "/?bot=bot-iris&env=env-local", "Iris"],
    ["bot:new", "/?bot=new&env=env-local", "New Bot"],
  ]);
});
