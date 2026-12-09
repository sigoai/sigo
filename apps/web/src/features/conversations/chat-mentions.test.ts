import { describe, expect, test } from "vitest";

import { chatFileMatch, chatMention } from "./chat-mentions.ts";

describe("chatMention", () => {
  test("is relative to the agent's folder when the file is inside it", () => {
    expect(chatMention("apps/web/a.ts", "/w/repo", "/w/repo")).toBe("apps/web/a.ts");
    expect(chatMention("apps/web/a.ts", "/w/repo", "/w/repo/apps/")).toBe("web/a.ts");
  });

  test("is absolute when the file sits outside the agent's folder", () => {
    expect(chatMention("docs/x.md", "/w/repo", "/w/repo/apps")).toBe("/w/repo/docs/x.md");
  });

  test("falls back to the root-relative path when either folder is unknown", () => {
    expect(chatMention("a.ts", undefined, "/w/repo")).toBe("a.ts");
    expect(chatMention("a.ts", "/w/repo", undefined)).toBe("a.ts");
  });

  test("quotes a path with spaces", () => {
    expect(chatMention("My Notes/a b.md", "/w", "/w")).toBe('"My Notes/a b.md"');
  });
});

describe("chatFileMatch", () => {
  test("splits name and folder and keeps only the name's part of the match", () => {
    expect(
      chatFileMatch(
        {
          path: "apps/web/chat-thread.tsx",
          kind: "file",
          matches: [
            [0, 4],
            [9, 14],
          ],
        },
        "/w",
        "/w",
      ),
    ).toEqual({
      mention: "apps/web/chat-thread.tsx",
      name: "chat-thread.tsx",
      dir: "apps/web",
      matches: [[0, 5]],
    });
    expect(chatFileMatch({ path: "README.md", kind: "file" }, "/w", "/w")).toEqual({
      mention: "README.md",
      name: "README.md",
      dir: "",
    });
  });
});
