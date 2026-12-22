import { expect, open, test } from "nsh/test";

test("terminal text and key settings follow what sigo-native keeps", async () => {
  const app = await open("./TerminalSettingsControls.fixture.tsx", { platform: "macos" });
  expect(app.shows("Terminal")).toBe(true);
  expect(app.shows("14")).toBe(true);

  await app.drag("label:Size", { x: 40 });
  await app.waitUntil(() => !app.shows("14"));

  await app.press("id:terminal-option-as-alt");
  await app.chooseMenuItem("Left");
  await app.waitFor("Left");
});
