import { expect, open, test } from "nsh/test";

const DIALOG = "id:device-request";
const openRequest = async (state: Record<string, string> = {}) => {
  const app = await open("./DeskDeviceRequest.fixture.tsx", {
    platform: "macos",
    width: 1440,
    height: 900,
    clock: {},
    storage: { sigo_fixture_state: JSON.stringify(state) },
  });
  await app.waitFor("iPhone wants to connect");
  return app;
};

test("a device that waits is let in with the code on the screen, and the dialog says so", async () => {
  const app = await openRequest();
  expect(app.shows("K7QM-2XFD")).toBe(true);
  expect(app.shows("label:Step 2 of 3, Approve here, now")).toBe(true);
  await app.wait(700);
  await app.press("id:device-request-approve");
  await app.waitFor("iPhone is connected");
  expect(app.shows("Calls: approve:iphone:K7QM-2XFD")).toBe(true);
  expect(app.shows("label:Step 3 of 3, Connected, done")).toBe(true);
  await app.press("id:device-request-done");
  await app.waitUntil(() => !app.shows(DIALOG));
});

test("neither typing nor a click that came too early answers a device", async () => {
  const app = await openRequest();
  await app.press("id:device-request-approve");
  await app.wait(700);
  for (const key of ["enter", "space", "mod+enter"]) await app.keyboard.press(key);
  expect(app.shows("Calls: ")).toBe(true);
  expect(app.shows("iPhone wants to connect")).toBe(true);
});

test("a request that was put aside stays away with a new code, and another device still asks", async () => {
  const app = await openRequest();
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows(DIALOG));
  await app.press("Ask again");
  await app.wait(100);
  expect(app.shows(DIALOG)).toBe(false);
  await app.press("Second");
  await app.waitFor("iPad wants to connect");
});

test("the dialog follows a new code, leaves with the request, and waits while it is held", async () => {
  const renewed = await openRequest({ later: "newCode" });
  await renewed.wait(600);
  await renewed.waitFor("WXYZ-2345");

  const gone = await openRequest({ later: "gone" });
  await gone.wait(600);
  await gone.waitUntil(() => !gone.shows(DIALOG));

  const held = await openRequest({ later: "held" });
  await held.wait(600);
  await held.waitUntil(() => !held.shows(DIALOG));
  await held.press("Second");
  await held.wait(100);
  expect(held.shows(DIALOG)).toBe(false);
  await held.press("Let go");
  await held.waitFor("iPhone wants to connect");
});

test("an answer that did not go through says so and can be given again", async () => {
  const app = await openRequest({ refuse: "true" });
  await app.wait(700);
  await app.press("id:device-request-deny");
  await app.waitFor("id:device-request-problem");
  expect(app.shows("K7QM-2XFD")).toBe(true);
  await app.press("id:device-request-approve");
  await app.waitFor("Calls: deny:iphone approve:iphone:K7QM-2XFD");
});
