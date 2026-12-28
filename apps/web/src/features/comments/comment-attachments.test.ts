import { readAttachmentPath } from "@sigo/collab/schema";
import { expect, it } from "vitest";

import {
  formatFileSize,
  joinCommentAttachments,
  splitCommentAttachments,
} from "./comment-attachments.ts";

const url = (id: string) => `/v1/workspaces/ws/attachments/${id}-of-comment`;
const trace = { name: "trace.zip", url: url("trace"), isImage: false, size: "2.4 MB" };
const shot = { name: "ipad.png", url: url("shot"), isImage: true, size: undefined };

it("writes files as the last lines of the text", () => {
  expect(joinCommentAttachments("See this:", [shot, trace])).toBe(
    [
      "See this:",
      "![ipad.png](/v1/workspaces/ws/attachments/shot-of-comment)",
      '[trace.zip](/v1/workspaces/ws/attachments/trace-of-comment "2.4 MB")',
    ].join("\n\n"),
  );
});

it.each(["", "One line", "Two\n\nblocks", "ends in space  ", "ends in a line\n", "```\ncode\n```"])(
  "gives %j and its files back as they were",
  (text) => {
    const markdown = joinCommentAttachments(text, [trace, shot]);
    expect(splitCommentAttachments(markdown)).toEqual({ text, attachments: [trace, shot] });
    expect(splitCommentAttachments(text)).toEqual({ text, attachments: [] });
  },
);

it("keeps a name that looks like Markdown", () => {
  const name = "a](https://evil.test) [b] *c* `d` \\ <e>.zip";
  const markdown = joinCommentAttachments("", [{ ...trace, name }]);
  expect(splitCommentAttachments(markdown).attachments).toEqual([{ ...trace, name }]);
});

it("shows a name without characters that turn it around", () => {
  const { attachments } = splitCommentAttachments(`[photo-\u202Egnp.exe](${url("trace")})`);
  expect(attachments[0]?.name).toBe("photo-gnp.exe");
});

it("leaves every other link in the text", () => {
  for (const text of [
    "[site](https://example.test/v1/workspaces/ws/attachments/trace-of-comment)",
    "[other](/v1/workspaces/ws/rooms/trace-of-comment)",
    "[up](/v1/workspaces/ws/attachments/../../../v1/accounts)",
    `[query](${url("trace")}?x=1)`,
    `See [trace.zip](${url("trace")})`,
  ])
    expect(splitCommentAttachments(text)).toEqual({ text, attachments: [] });
  expect(readAttachmentPath("javascript:alert(1)")).toBeUndefined();
  expect(readAttachmentPath(url("trace"))).toBe(url("trace"));
});

it.each([
  [1, "1 B"],
  [1023, "1023 B"],
  [2_048, "2 KB"],
  [1_048_500, "1 MB"],
  [2_516_582, "2.4 MB"],
  [26_214_400, "25 MB"],
])("says %i bytes as %s", (bytes, said) => {
  expect(formatFileSize(bytes)).toBe(said);
});
