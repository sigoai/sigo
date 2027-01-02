import { expect, test } from "vitest";

import { botPanelGeometry, clampBotHomeWidth } from "./bot-page-geometry.ts";

test.each([
  // 824 = 4 + 480 + 4 + 332 + 4
  [1176, 332, { placement: "beside", width: 332, inset: 4 }],
  [824, 332, { placement: "beside", width: 332, inset: 4 }],
  [823, 332, { placement: "over", width: 332, inset: 8 }],
  [900, 472, { placement: "over", width: 472, inset: 8 }],
  [320, 332, { placement: "over", width: 304, inset: 8 }],
])("a page of %ipx places a Bot home of %ipx", (page, wanted, expected) => {
  expect(botPanelGeometry(page, wanted)).toMatchObject(expected);
});

test("a page that was not measured yet has room for both cards", () => {
  expect(botPanelGeometry(undefined, 332)).toMatchObject({ placement: "beside", width: 332 });
});

test("dragging cannot take the conversation below 480px, and does not change the placement", () => {
  const beside = botPanelGeometry(900, 332, "beside");
  expect(beside.maxWidth).toBe(408);
  expect(clampBotHomeWidth(900, beside.maxWidth)).toBe(408);
  expect(clampBotHomeWidth(10, beside.maxWidth)).toBe(272);
  expect(botPanelGeometry(800, 280, "over")).toMatchObject({ placement: "over", maxWidth: 472 });
});
