import { expect, test } from "nsh/test";

import { imagePath } from "./chat-attachments.ts";

test("the path of an image is the same before and after it is quoted for a shell", () => {
  expect(imagePath("'/tmp/shot 1.png'")).toBe("/tmp/shot 1.png");
  expect(imagePath("'/tmp/it'\\''s.png'")).toBe("/tmp/it's.png");
  expect(imagePath("/tmp/shot.png")).toBe("/tmp/shot.png");
});
