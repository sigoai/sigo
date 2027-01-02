import { expect, open, test } from "nsh/test";
import type { LayoutCommand } from "sigo-native";

test("Cancel and Save stay in the title row at every width", async () => {
  const intents: unknown[] = [];
  const app = await open("./PaneResizeActions.fixture.tsx", {
    width: 1120,
    height: 560,
    modules: {
      "sigo-native": {
        "SigoLayout.dispatch": (intent: LayoutCommand) => {
          intents.push(intent);
          return {};
        },
      },
    },
  });
  for (const width of [260, 259, 96]) {
    await app.press(`id:resize-at-${width}`);
    const card = app.layout("id:pane-card-p1");
    const title = app.layout("id:pane-title-row-p1");
    if (!card || !title) throw new Error("the first card is shown");
    expect(card.width).toBe(width);
    for (const action of ["cancel", "save"]) {
      const box = app.layout(`id:pane-resize-${action}-p1`);
      if (!box) throw new Error(`${action} is not shown at ${width}px`);
      expect(box.x + box.width).toBeLessThanOrEqual(card.x + card.width);
      expect(box.x).toBeGreaterThanOrEqual(card.x);
      // `resize_keys.rs` lets a click through only in the title row.
      expect(title.height).toBe(36);
      expect(box.y + box.height).toBeLessThanOrEqual(title.y + title.height);
    }
    expect(app.shows("Cancel")).toBe(width === 260);
  }
  intents.length = 0;
  await app.press("id:pane-resize-cancel-p1");
  await app.press("id:pane-resize-save-p1");
  expect(intents).toEqual([{ type: "cancelPaneResize" }, { type: "finishPaneResize" }]);
});
