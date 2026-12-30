import { expect, test } from "nsh/test";

import { namedFile, readReply } from "./chat-files.ts";

const FOLDER = "/Users/ada/code/sigo";

test("a path is found from where the agent works, without its line", () => {
  const files: Readonly<Record<string, string>> = {
    "/Users/ada/notes/工资-确认稿.md": "/Users/ada/notes/工资-确认稿.md",
    "/Users/ada/My notes.md": "/Users/ada/My notes.md",
    "/tmp/build": "/tmp/build",
    "~/notes/a.md": "/Users/ada/notes/a.md",
    "src/menus.ts:42": `${FOLDER}/src/menus.ts`,
    "./src/menus.ts:42:7": `${FOLDER}/src/menus.ts`,
    "../other/a.ts#L4-L9": "/Users/ada/code/other/a.ts",
    "app/(main)/[id]/page.tsx": `${FOLDER}/app/(main)/[id]/page.tsx`,
  };
  for (const [text, path] of Object.entries(files)) {
    expect(namedFile(text, FOLDER, null)).toBe(path);
  }
});

test("commands, branches, addresses and code are no files", () => {
  const others = [
    "/cost",
    "/api/v1/users.json",
    "origin/main",
    "and/or",
    "https://sigo.sh/a.html",
    "mailto:ada@sigo.sh",
    "src/**/*.ts",
    "pnpm test src/a.ts",
    "/usr/bin/env node",
    "console.log",
    "cmd+d",
    "1.5/2.0",
    "",
  ];
  for (const text of others) expect(namedFile(text, FOLDER, FOLDER)).toBe(null);
  expect(namedFile("menus.ts", FOLDER, null)).toBe(null);
  expect(namedFile("src/menus.ts", "", null)).toBe(null);
});

test("a name alone is beside the last whole path of the same reply, and links count too", () => {
  const paths = (markdown: string) =>
    [...JSON.stringify(readReply(markdown, FOLDER, false)).matchAll(/"path":"([^"]*)"/gu)].map(
      ([, path]) => path,
    );
  expect(paths("`a.png`, then `/tmp/x/list.md` with **`b.png`**")).toEqual([
    "/tmp/x/list.md",
    "/tmp/x/b.png",
  ]);
  expect(paths("- `src/a.ts`\n\n| File |\n| --- |\n| `src/b.ts` |\n\n```\nsrc/c.ts\n```")).toEqual([
    `${FOLDER}/src/a.ts`,
    `${FOLDER}/src/b.ts`,
  ]);
  expect(paths("[a](src/a.ts:3) [b](file:///tmp/my%20b.md) [web](https://sigo.sh/a.md)")).toEqual([
    `${FOLDER}/src/a.ts`,
    "/tmp/my b.md",
  ]);
});
