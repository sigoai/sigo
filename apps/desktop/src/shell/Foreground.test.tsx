import { expect, open, test } from "nsh/test";

const isSelected = (app: Awaited<ReturnType<typeof open>>, n: number) =>
  app.accessibility(agent(n))?.selected;
const agent = (n: number) => `id:sidebar-row-agent:terminal:local:core-fixture:t${n}`;

const openShell = async () => {
  const app = await open("./Foreground.fixture.tsx", {
    platform: "macos",
    width: 1440,
    height: 900,
  });
  await app.waitFor(agent(20));
  await app.waitFor("id:sidebar-row-space:local:core-fixture:space-12");
  const cost = async (selector: string) => {
    const before = app.workCounts();
    await app.press(selector);
    const after = app.workCounts();
    return { ops: after.ops - before.ops, mountItems: after.mountItems - before.mountItems };
  };
  return { app, cost };
};

// Work that does not depend on how many rows the sidebar has: a click that rebuilds every row costs
// about 1000 mount items here, and a person sees it as a late switch.
test("foreground: focusing another pane changes only what was and what is in front", async () => {
  const { app, cost } = await openShell();
  await cost("id:front-pane-2");
  const back = await cost("id:front-pane-1");
  expect(isSelected(app, 1)).toBe(true);
  expect(isSelected(app, 2)).toBe(false);
  expect(back.mountItems).toBeLessThan(30);
});

test("foreground: a tab that was in front before comes back without being built again", async () => {
  const { app, cost } = await openShell();
  await cost("id:front-tab-2");
  await cost("id:front-pane-1");
  const again = await cost("id:front-tab-2");
  expect(isSelected(app, 5)).toBe(true);
  expect(again.mountItems).toBeLessThan(150);
});
