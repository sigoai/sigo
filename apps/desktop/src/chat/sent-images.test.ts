import { expect, test } from "nsh/test";

import { splitSentMessage } from "./sent-images.ts";

// Same cases as contexts/conversations/src/display/chat-attachments.test.ts, whose first message
// was recorded from Claude Code's transcript.
test("takes the quoted images a message starts with, as they were sent", () => {
  expect(
    splitSentMessage(
      "'/Users/jojo/.local/state/herdr-core/default/files/t70/sigo-chat.png' 这个样式还有问题",
    ),
  ).toEqual({
    images: ["'/Users/jojo/.local/state/herdr-core/default/files/t70/sigo-chat.png'"],
    text: "这个样式还有问题",
  });
  expect(splitSentMessage("'/tmp/a.png' '/tmp/it'\\''s.JPG'")).toEqual({
    images: ["'/tmp/a.png'", "'/tmp/it'\\''s.JPG'"],
    text: "",
  });
  expect(splitSentMessage('"C:\\Users\\me\\shot.webp" look')).toEqual({
    images: ['"C:\\Users\\me\\shot.webp"'],
    text: "look",
  });
});

test("leaves text alone when it does not start with a quoted image", () => {
  for (const text of [
    "compare '/tmp/a.png'",
    "'/tmp/notes.txt' read this",
    "'quoted words' here",
  ]) {
    expect(splitSentMessage(text)).toEqual({ images: [], text });
  }
});
