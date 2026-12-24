import { expect, open, test } from "nsh/test";

const MACOS = { width: 677, height: 460, platform: "macos" } as const;
const CARD = "id:explainer-ready-p1";

test("the card names the Explainer and shows its title large until the picture is here", async () => {
  const app = await open("./ExplainerReadyCard.fixture.tsx", MACOS);
  await app.waitFor("“How a terminal reaches your phone” is ready");
  expect(app.shows("id:explainer-ready-plain-p1")).toBe(true);
  expect(app.shows("id:explainer-ready-p2")).toBe(false);

  await app.press("id:btn-picture");
  await app.waitFor("id:explainer-ready-picture-p1");
  expect(app.shows("id:explainer-ready-plain-p1")).toBe(false);
});

test("the card leaves the line with the cursor free", async () => {
  const app = await open("./ExplainerReadyCard.fixture.tsx", MACOS);
  await app.waitFor(CARD);
  const pane = app.layout("id:fixture-pane")!;
  const low = app.layout(CARD)!;
  expect(low.y + low.height).toBe(pane.y + pane.height - 12);

  await app.press("id:btn-prompt-low");
  await app.waitUntil(() => app.layout(CARD)!.y < low.y);
  const high = app.layout(CARD)!;
  expect(high.y + high.height).toBe(pane.y + 340 - 17);
});

test("the key is shown only where it acts", async () => {
  const app = await open("./ExplainerReadyCard.fixture.tsx", MACOS);
  await app.waitFor("⇧⌘X");
  await app.press("id:btn-blur");
  await app.waitUntil(() => !app.shows("⇧⌘X"));
});

test("Open and Later take the card away", async () => {
  const app = await open("./ExplainerReadyCard.fixture.tsx", MACOS);
  await app.press("id:explainer-ready-open-p1");
  await app.waitFor("text:answer:open");
  expect(app.shows(CARD)).toBe(false);

  const again = await open("./ExplainerReadyCard.fixture.tsx", MACOS);
  await again.press("id:explainer-ready-later-p1");
  await again.waitFor("text:answer:later");
  expect(again.shows(CARD)).toBe(false);
});
