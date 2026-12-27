import { expect, open, test } from "nsh/test";

// A prop that holds an element builds it on every read. Spreading a condition over it
// (`{...(props.tooltip !== undefined && { tooltip: props.tooltip })}`) reads it twice for each prop
// the control looks up, which made 52 tooltips for one button.
test("ui: a button builds its tooltip once, and its other props stay live", async () => {
  const app = await open("./PassedProps.fixture.tsx", { platform: "macos" });
  await app.press("id:show");
  await app.press("id:count");
  await app.waitFor("made 2");
  expect(app.accessibility("id:icon")?.disabled ?? false).toBe(false);
  await app.press("id:disable");
  expect(app.accessibility("id:icon")?.disabled).toBe(true);
});

test("ui: a settled value comes after the changes, once and with the last of them", async () => {
  const app = await open("./PassedProps.fixture.tsx", { platform: "macos" });
  await app.waitFor("settled 0 of 0");
  await app.press("id:burst");
  await app.waitFor("settled 5 of 5");
});
