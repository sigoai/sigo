import { type App, expect, type LayoutTreeNode, open, test } from "nsh/test";

const COMPUTER = ["env-local", "core-local"];
const RUST = ["fn one() {}", "fn two() {}", "fn three() {}", "fn four() {}"].join("\n");

interface FileOptions {
  readonly file: Record<string, unknown>;
  readonly next?: Record<string, unknown>;
  /** A function answers with a promise, a value at once like the real export. */
  readonly native?: Record<string, string | ((...args: never[]) => unknown)>;
}

function openFile({ file, next = {}, native = {} }: FileOptions): Promise<App> {
  return open("./FileContent.fixture.tsx", {
    width: 1440,
    height: 900,
    colorScheme: "dark",
    reducedMotion: true,
    platform: "macos",
    storage: {
      sigo_fixture_file: JSON.stringify(file),
      sigo_fixture_next: JSON.stringify(next),
    },
    modules: { "sigo-native": native },
  });
}

function nodes(tree: readonly LayoutTreeNode[]): LayoutTreeNode[] {
  return tree.flatMap((node) => [node, ...nodes(node.children)]);
}

/** The images inside the view with `testID`. */
function imagesIn(app: App, testID: string) {
  const part = nodes(app.layoutTree()).find((node) => node.testID === testID);
  return nodes(part?.children ?? []).filter(({ type }) => type === "image");
}

const MARKDOWN = [
  "# Sigo",
  "",
  "An **AI workbench**.",
  "",
  "- Computers",
  "  - This computer",
  "",
  "| Word | Meaning |",
  "| --- | --- |",
  "| Space | A group of panes |",
  "",
  "```sh",
  "pnpm install",
  "```",
  "",
  "See the [glossary](docs/GLOSSARY.md) or [the site](https://sigo.test).",
  "",
  "![architecture](https://tracker.test/pixel.png)",
  "",
  '<img src="https://tracker.test/html.png" alt="logo">',
].join("\n");

for (const surface of ["peek", "pane"]) {
  const part = surface === "peek" ? "file-peek-markdown" : "file-pane-markdown-p1";
  test(`Markdown in a ${surface} is an article, not its source, and loads nothing`, async () => {
    const links: unknown[][] = [];
    const app = await openFile({
      file: {
        surface,
        name: "README.md",
        resolvedPath: "/Users/dev/sigo/README.md",
        views: { hasDiff: false, isMarkdown: true },
        viewMode: "preview",
        content: MARKDOWN,
      },
      native: {
        "SigoFiles.openFileLink": (...args: unknown[]) => {
          links.push(args);
          return null;
        },
      },
    });
    const shown = app.texts();
    for (const text of [
      "Sigo",
      "Computers",
      "This computer",
      "Word",
      "Space",
      "A group of panes",
    ]) {
      expect(shown.includes(text)).toBe(true);
    }
    const all = shown.join("\n");
    expect(all.includes("pnpm install")).toBe(true);
    for (const source of ["# Sigo", "**", "| ---", "```", "](", "<img", "tracker.test"]) {
      expect(all.includes(source)).toBe(false);
    }
    // The nested item stands further in than its parent.
    const left = (text: string) => app.layout(text)?.x ?? 0;
    expect(left("This computer")).toBeGreaterThan(left("Computers"));
    expect(app.shows(`id:${part}`)).toBe(true);
    expect(imagesIn(app, part)).toEqual([]);

    await app.press("text:glossary");
    await app.press("text:the site");
    const from = [...COMPUTER, "/Users/dev/sigo/README.md"];
    expect(links).toEqual([
      [...from, "docs/GLOSSARY.md"],
      [...from, "https://sigo.test"],
    ]);
  });
}

test("a link to a file of an offline computer says why it does not open", async () => {
  const app = await openFile({
    file: {
      name: "README.md",
      views: { hasDiff: false, isMarkdown: true },
      viewMode: "preview",
      content: MARKDOWN,
    },
    native: { "SigoFiles.openFileLink": "/Users/dev/sigo/docs/GLOSSARY.md" },
  });
  await app.press("text:glossary");
  await app.waitFor("Cannot open GLOSSARY.md while offline.");
  expect(app.shows("id:file-peek-markdown")).toBe(true);
});

test("a pane switches Markdown between the article and its source", async () => {
  const app = await openFile({
    file: {
      surface: "pane",
      name: "README.md",
      views: { hasDiff: false, isMarkdown: true },
      content: MARKDOWN,
    },
  });
  expect(app.shows("id:file-pane-markdown-p1")).toBe(true);
  await app.press("id:file-pane-tab-file-p1");
  await app.waitFor("id:file-pane-code-p1");
  expect(app.shows("# Sigo")).toBe(true);
});

test("a file from a terminal link opens at its line", async () => {
  const content = Array.from({ length: 400 }, (_, i) => `row ${i + 1}`).join("\n");
  const app = await openFile({ file: { name: "a.txt", content, highlightLine: 300 } });
  await app.waitFor("row 300");
  expect(app.shows("row 1")).toBe(false);
});

test("text selected in File Peek picks its lines, and Copy takes them", async () => {
  const sent: unknown[][] = [];
  const app = await openFile({
    file: { path: "src/lib.rs", name: "lib.rs", content: RUST },
    native: {
      "SigoFiles.insertIntoFocusedTerminal": (...args: unknown[]) => {
        sent.push(args);
        return null;
      },
    },
  });
  await app.drag("text:fn two() {}", "text:fn four() {}");
  await app.keyboard.press("cmd+c");
  expect(app.clipboard()?.split("\n").length).toBe(3);
  await app.press("id:file-peek-send-selection");
  expect(sent).toEqual([[...COMPUTER, "src/lib.rs:2-4"]]);

  // The numbers pick whole lines.
  await app.press("text:1");
  await app.press("text:2");
  await app.press("id:file-peek-send-selection");
  expect(sent.at(-1)).toEqual([...COMPUTER, "src/lib.rs:1-2"]);
  await app.press("text:1");
  await app.press("Copy");
  expect(app.clipboard()).toBe("fn one() {}");
  // The same number again picks nothing.
  await app.press("text:1");
  expect(app.shows("id:file-peek-selection-toolbar")).toBe(false);
  // So does a click in the text.
  await app.press("text:3");
  expect(app.shows("id:file-peek-selection-toolbar")).toBe(true);
  await app.press("text:fn one() {}");
  expect(app.shows("id:file-peek-selection-toolbar")).toBe(false);
});

/** The texts on rows in the In progress color. */
function tintedTexts(app: App): string[] {
  const tinted = Array.from({ length: 2_000 }, (_, id) => `view:${id}`).filter(
    (view) => app.viewStyle(view)?.backgroundColor === "#f2a33a1f",
  );
  const rows = tinted.flatMap((view) => app.layout(view) ?? []);
  return app.texts().filter((text) => {
    const at = app.layout(`text:${text}`);
    return rows.some((row) => at && at.y >= row.y && at.y < row.y + row.height && at.x >= row.x);
  });
}

test("the lines an agent writes are tinted until it is done", async () => {
  const app = await openFile({
    file: {
      name: "lib.rs",
      content: RUST,
      liveAgent: "claude",
      writtenLines: [{ start: 2, end: 3 }],
    },
    next: { liveAgent: null, writtenLines: [] },
  });
  expect(tintedTexts(app)).toEqual(["fn two() {}", "fn three() {}"]);
  await app.press("id:next-version");
  expect(tintedTexts(app)).toEqual([]);
});

test("an image is drawn from the bytes the computer sent, and one that cannot be drawn says so", async () => {
  // A PNG of 1 x 1 pixel.
  const png =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const asked: number[] = [];
  const app = await openFile({
    file: {
      kind: "image",
      name: "a.png",
      mime: "image/png",
      imageId: 7,
      actions: { isLocal: false, canOpenExternally: true, canPinAsPane: true },
      content: "",
    },
    next: { imageId: 8 },
    native: {
      "SigoFiles.fileImage": (id: number) => {
        asked.push(id);
        return Uint8Array.from(atob(png), (char) => char.charCodeAt(0));
      },
    },
  });
  expect(asked).toEqual([7]);
  expect(imagesIn(app, "file-peek-image").length).toBe(1);
  await app.failImages("*");
  await app.press("id:next-version");
  expect(asked).toEqual([7, 8]);
  await app.waitFor("id:file-peek-image-error");
  expect(app.shows("This image can't be shown")).toBe(true);
});

test("a file of 10,000 lines makes no more views than a short one", async () => {
  const lines = (count: number) =>
    Array.from({ length: count }, (_, i) => `const value${i} = compute(${i}, "text"); // ok`).join(
      "\n",
    );
  const views = async (count: number) => {
    const content = lines(count);
    expect(content.length).toBeLessThan(512 * 1024);
    const app = await openFile({ file: { surface: "pane", name: "big.ts", content } });
    const atTop = nodes(app.layoutTree()).length;
    await app.scroll("id:file-pane-code-p1", 2_000);
    const scrolled = nodes(app.layoutTree()).length;
    // `nsh test --trace` shows these counts beside the time of each commit.
    console.log(`${count} lines, ${content.length} bytes: ${atTop} views, ${scrolled} scrolled`);
    return Math.max(atTop, scrolled);
  };
  const short = await views(200);
  expect(await views(10_000)).toBeLessThanOrEqual(short + 20);
});
