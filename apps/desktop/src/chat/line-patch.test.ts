import { expect, test } from "nsh/test";

import { LINE, type ChatLine } from "./chat-state.ts";
import { patchOf } from "./line-patch.ts";

test("the lines of a change become a patch with one hunk for each part", () => {
  const line = (kind: ChatLine["kind"], text: string, number = 0) => ({ kind, text, number });
  expect(
    patchOf("src/a.ts", [
      line(LINE.head, "src/a.ts"),
      line(LINE.plain, "one", 4),
      line(LINE.removed, "two", 5),
      line(LINE.added, "2", 5),
      line(LINE.added, "3", 6),
      line(LINE.head, "@@"),
      line(LINE.removed, "last", 40),
    ]),
  ).toBe(
    [
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -4,2 +4,3 @@",
      " one",
      "-two",
      "+2",
      "+3",
      "@@ -40,1 +40,0 @@",
      "-last",
    ].join("\n"),
  );
});
