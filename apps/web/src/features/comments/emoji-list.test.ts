import { expect, it } from "vitest";

import { loadEmojiGroups, searchEmoji } from "./emoji-list.ts";

const groups = await loadEmojiGroups();
const find = (query: string) => searchEmoji(groups, query).map(({ emoji }) => emoji);

it("lists only what the Service accepts as one emoji", () => {
  const all = groups.flatMap(({ entries }) => entries.map(({ emoji }) => emoji));
  expect(all.length).toBeGreaterThan(1_800);
  expect(new Set(all).size).toBe(all.length);
  // The rule of `handleSetTaskCommentReaction`.
  const oneEmoji = new RegExp("^\\p{RGI_Emoji}$", "v");
  expect(all.filter((emoji) => !oneEmoji.test(emoji))).toEqual([]);
});

it("finds an emoji by its name or by what people call it, its name first", () => {
  expect(find("thumbs up")[0]).toBe("👍");
  expect(find("+1")).toContain("👍");
  expect(find("tada")).toEqual(["🎉"]);
  expect(find(" Rocket ")[0]).toBe("🚀");
  expect(find("cat")[0]).toBe("🐈");
  expect(find("japan")).toContain("🇯🇵");
  expect(find("eyes heart")[0]).toBe("😍");
  expect(find("qwertyuiop")).toEqual([]);
});
