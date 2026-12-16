import { describe, expect, test } from "vitest";

import { mentionParts, sentImages } from "./chat-attachments.ts";

describe("sentImages", () => {
  test("takes the quoted images a message starts with, as Claude Code's transcript holds them", () => {
    // Recorded 2026-12-11 from a message sent through Chat.
    expect(
      sentImages(
        "'/Users/jojo/.local/state/herdr-core/default/files/t70/sigo-chat.png' 这个样式还有问题",
      ),
    ).toEqual({
      images: ["/Users/jojo/.local/state/herdr-core/default/files/t70/sigo-chat.png"],
      text: "这个样式还有问题",
    });
    expect(sentImages("'/tmp/a.png' '/tmp/it'\\''s.JPG'")).toEqual({
      images: ["/tmp/a.png", "/tmp/it's.JPG"],
      text: "",
    });
    expect(sentImages('"C:\\Users\\me\\shot.webp" look')).toEqual({
      images: ["C:\\Users\\me\\shot.webp"],
      text: "look",
    });
  });

  test("leaves text alone when it does not start with a quoted image", () => {
    expect(sentImages("compare '/tmp/a.png'")).toEqual({
      images: [],
      text: "compare '/tmp/a.png'",
    });
    expect(sentImages("'/tmp/notes.txt' read this")).toEqual({
      images: [],
      text: "'/tmp/notes.txt' read this",
    });
    expect(sentImages("'quoted words' here")).toEqual({ images: [], text: "'quoted words' here" });
  });
});

describe("mentionParts", () => {
  test("keeps a quoted path together and leaves sentence punctuation in the message", () => {
    expect(mentionParts('Compare @"docs/Work notes.md", then reply')).toEqual([
      "Compare ",
      { mention: "docs/Work notes.md" },
      ", then reply",
    ]);
  });

  test("splits out @ file references, without the punctuation after them", () => {
    expect(
      mentionParts("Compare @apps/web/src/ui/chat-thread.tsx with @README.md, then fix"),
    ).toEqual([
      "Compare ",
      { mention: "apps/web/src/ui/chat-thread.tsx" },
      " with ",
      { mention: "README.md" },
      ", then fix",
    ]);
    expect(mentionParts("@src/ first")).toEqual([{ mention: "src/" }, " first"]);
  });

  test("leaves e-mail addresses and plain @names as text", () => {
    expect(mentionParts("mail me@example.com or ask @claude")).toEqual([
      "mail me@example.com or ask @claude",
    ]);
  });
});
