import { expect, open, test } from "nsh/test";

test("Cancel and Save stay inside the first card and clear of the window controls at every width", async () => {
  const intents: unknown[] = [];
  const app = await open("./PaneResizeActions.fixture.tsx", {
    width: 1120,
    height: 560,
    modules: {
      "sigo-native": {
        "SigoLayout.dispatch": (intent: string) => {
          intents.push(JSON.parse(intent));
          return {};
        },
      },
    },
  });
  for (const width of [186, 185, 96]) {
    await app.press(`id:resize-at-${width}`);
    const card = app.layout("id:pane-card-p1");
    const title = app.layout("id:pane-title-row-p1");
    if (!card || !title) throw new Error("the first card is shown");
    expect(card.width).toBe(width);
    for (const action of ["cancel", "save"]) {
      const box = app.layout(`id:pane-resize-${action}-p1`);
      if (!box) throw new Error(`${action} is not shown at ${width}px`);
      expect(box.x + box.width).toBeLessThanOrEqual(card.x + card.width);
      // The window controls and the sidebar button take the first 106px of the title row.
      const left = box.y < title.y + title.height ? card.x + 106 : card.x;
      expect(box.x).toBeGreaterThanOrEqual(left);
      // `resize_keys.rs` lets a click through only here: the title row and, under a card narrower
      // than 186px, 76 by 30 at the right. Change its constants together with these numbers.
      expect(title.height).toBe(44);
      if (box.y >= card.y + 44) {
        expect(width).toBeLessThan(186);
        expect(box.x).toBeGreaterThanOrEqual(card.x + card.width - 76);
        expect(box.y + box.height).toBeLessThanOrEqual(card.y + 44 + 30);
      }
    }
  }
  intents.length = 0;
  await app.press("id:pane-resize-cancel-p1");
  await app.press("id:pane-resize-save-p1");
  expect(intents).toEqual([{ type: "cancelPaneResize" }, { type: "finishPaneResize" }]);
});
