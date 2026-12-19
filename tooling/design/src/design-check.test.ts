import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import { hashSource } from "./board-source.ts";
import { readBoards } from "./boards.ts";
import { CANVAS_STYLESHEETS_PATH } from "./canvas-stylesheets.ts";
import { DESIGN_CHECKS, checkDesign } from "./check.ts";
import { generateDesign } from "./generate.ts";
import { shrinkLiteralBaseline, writeLiteralBaseline } from "./literal-colors.ts";
import { boardLoader, renderBoard } from "./render.ts";

// Each case builds a minimal repo in a temp directory: two boards, canvas.json, one component source file, the manifest,
// the generated README and spec.md.
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const props = (value: object) => `data-props='${JSON.stringify(value)}'`;

const README = `# Design

<!-- design:boards:start -->
<!-- design:boards:end -->

## Exceptions to the boards

<!-- design:exceptions:start -->
<!-- design:exceptions:end -->
`;

type Manifest = { entries: Record<string, unknown>[] };

function validManifest(): Manifest {
  return {
    entries: [
      {
        board: "DeskThing",
        state: { mode: "a" },
        platform: "desktop",
        target: { component: "apps/web/src/thing.tsx#Thing" },
        fixture: "gallery:thing",
        status: "implemented",
      },
      {
        board: "DeskThing",
        state: { mode: "b", open: "true|false" },
        platform: "web",
        target: { component: "apps/web/src/thing.tsx#OtherThing" },
        fixture: "e2e:tooling/tests/thing.spec.ts#Thing case",
        status: "partial",
        exceptions: [
          {
            state: { mode: "b" },
            what: "no animation",
            reason: "waiting on motion token",
            ticket: "SIGO-7",
          },
        ],
      },
      {
        board: "IOSPlain",
        state: {},
        platform: "ios",
        target: {},
        status: "not-started",
      },
    ],
  };
}

function write(root: string, path: string, content: string) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

/** Board source: template (with copy, tokens, shared components, control flow) + canvas script. */
function deskThing(thing: object) {
  return `<!doctype html>
<html><head><title>Thing</title></head><body>
<x-dc>
<helmet><style>.t-dark{--local-bg:var(--surface-card)}</style></helmet>
<section aria-label="Thing panel" class="{{themeClass}}" style="background: var(--surface-card); color: var(--fg)">
  <h1>Title text</h1>
  <p>See PR #128 discussion</p>
  <svg width="8" height="8"><circle fill="url(#fade)" r="4"></circle></svg>
  <sc-if value="{{open}}">
    <button type="button" aria-label="Close panel">Close</button>
  </sc-if>
  <sc-for list="{{rows}}" as="r"><span>{{r.label}}</span></sc-for>
  <dc-import name="IOSPlain" theme="{{theme}}"></dc-import>
</section>
</x-dc>
<script type="text/x-dc" data-dc-script ${props(thing)}>
class Component extends DCLogic {
  renderVals() {
    const theme = this.props.theme;
    return { note: 'Hint in script', label: 'Inbox', style: 'color: var(--fg-muted);', mode: 'keys',
      theme, themeClass: theme === 'light' ? 'sd-light' : 'sd-dark', open: this.props.open, rows: [{ label: 'One row' }] };
  }
}
</script>
</body></html>`;
}

/** Plain board: no state axes; DeskThing mounts it as a child board via `<dc-import>` and passes theme. */
const IOS_PLAIN = `<x-dc><article class="{{cls}}">{{title}}</article></x-dc>
<script type="text/x-dc" data-dc-script ${props({ $preview: {} })}>
class Component extends DCLogic {
  renderVals() {
    return { cls: 'card ' + (this.props.theme || 'fixed'), title: 'Card' };
  }
}
</script>`;

/** Builds a repo that passes the checks; `edit` changes the inputs before the README is generated. */
function repo(edit: (manifest: Manifest) => void = () => {}) {
  const root = mkdtempSync(join(tmpdir(), "design-check-"));
  roots.push(root);
  const thing = {
    theme: { editor: "enum", options: ["dark", "light"], default: "dark" },
    mode: { editor: "enum", options: ["a", "b"], default: "a" },
    open: { editor: "boolean", default: false },
    lines: { editor: null },
    $preview: { width: 100, height: 100 },
  };
  write(root, "docs/design/DeskThing.dc.html", deskThing(thing));
  write(root, "docs/design/IOSPlain.dc.html", IOS_PLAIN);
  write(
    root,
    "docs/design/canvas.json",
    JSON.stringify({
      boards: {
        "DeskThing.dc.html": { title: "Desktop · Thing" },
        "IOSPlain.dc.html": { title: "iOS · Plain" },
      },
    }),
  );
  write(
    root,
    "apps/web/src/thing.tsx",
    "export function Thing() {}\nfunction OtherThing() {}\nexport { OtherThing };\n",
  );
  write(root, "apps/web/src/gallery/catalog.ts", 'export const ENTRIES = [{ id: "thing" }];\n');
  write(root, "tooling/tests/thing.spec.ts", 'test("Thing case", async () => {});\n');
  write(
    root,
    "apps/mobile/src/dev/gallery/entries/chat.tsx",
    'export const chat = [{ component: "RequestCard" }];\n',
  );
  write(root, ".agents/skills/verify-mobile/SKILL.md", "# verify-mobile\n");
  const manifest = validManifest();
  edit(manifest);
  write(root, "docs/design/manifest.json", JSON.stringify(manifest, null, 2));
  write(root, "docs/design/README.md", README);
  write(root, "docs/design/sigo-desk.css", DESK_SHEET);
  write(root, CANVAS_STYLESHEETS_PATH, stylesheetRecord(hashSource(DESK_SHEET)));
  generateDesign(root);
  return root;
}

const DESK_SHEET = ".sd-dark { --fg: #fff; }\n";
const DESK_BLOB = "/_blob/0123456789abcdef0123456789abcdef";

function stylesheetRecord(uploaded: string, path = "docs/design/sigo-desk.css") {
  return JSON.stringify({ sheets: [{ path, uploaded, blob: DESK_BLOB }] });
}

/** Problems that make design:check fail. */
const messages = (root: string) =>
  checkDesign(root)
    .filter((problem) => problem.level === "error")
    .map((problem) => problem.message);

describe("design:check", () => {
  test("complete and consistent input passes", () => {
    expect(messages(repo())).toEqual([]);
  });

  test("fails when a board has no record", () => {
    const root = repo((manifest) => {
      manifest.entries.pop();
    });
    expect(messages(root)).toContain("board IOSPlain.dc.html has no record in the manifest");
  });

  test("fails when a state value of a board has no record", () => {
    const root = repo((manifest) => {
      manifest.entries[1]!.state = { mode: "a", open: "true|false" };
    });
    expect(messages(root)).toContain(
      "board DeskThing.dc.html state mode=b has no record in the manifest",
    );
  });

  test("fails when a record references a missing board, attribute, or value", () => {
    const root = repo((manifest) => {
      manifest.entries.push({ ...manifest.entries[0]!, board: "Ghost" });
      manifest.entries[0]!.state = { mode: "a", size: "lg" };
      manifest.entries[1]!.state = { mode: "b|c", open: "true|false" };
    });
    expect(messages(root)).toEqual(
      expect.arrayContaining([
        "entries[3] (Ghost · desktop): board Ghost.dc.html does not exist",
        "entries[0] (DeskThing · desktop): state.size is not a state attribute of the board (options: mode, open)",
        "entries[1] (DeskThing · web): state.mode=c is not a value of the board (a / b)",
      ]),
    );
  });

  test("fails when the target component file or export does not exist", () => {
    const root = repo((manifest) => {
      manifest.entries[0]!.target = { component: "apps/web/src/missing.tsx#Thing" };
      manifest.entries[1]!.target = { component: "apps/web/src/thing.tsx#Nope" };
    });
    expect(messages(root)).toEqual([
      "entries[0] (DeskThing · desktop): component file apps/web/src/missing.tsx does not exist",
      "entries[1] (DeskThing · web): apps/web/src/thing.tsx does not export Nope",
    ]);
  });

  test("fails when an implemented record has no target or its route does not exist", () => {
    const root = repo((manifest) => {
      manifest.entries[0]!.target = {};
      manifest.entries[1]!.target = { route: "/settings/appearance" };
    });
    expect(messages(root)).toEqual([
      "entries[0] (DeskThing · desktop): status is implemented, target must set component or route",
      "entries[1] (DeskThing · web): route /settings/appearance does not appear in any apps/*/src source",
    ]);
    write(root, "apps/web/src/routes.ts", 'export const appearance = "/settings/appearance";\n');
    expect(messages(root)).toEqual([
      "entries[0] (DeskThing · desktop): status is implemented, target must set component or route",
    ]);
  });

  const fixtureMessages = (root: string) =>
    checkDesign(root)
      .filter((problem) => problem.check === "fixtures")
      .map((problem) => problem.message);

  test("passes when all four fixture prefixes point at real sources", () => {
    const root = repo((manifest) => {
      manifest.entries[0]!.fixture = "mobile-gallery:RequestCard";
      manifest.entries[1]!.fixture = "manual:verify-mobile";
    });
    expect(fixtureMessages(root)).toEqual([]);
  });

  test("fails when implemented / partial has no fixture or not-started has one", () => {
    const root = repo();
    const manifest = JSON.parse(readFileSync(join(root, "docs/design/manifest.json"), "utf8"));
    delete manifest.entries[0].fixture;
    manifest.entries[2].fixture = "gallery:thing";
    write(root, "docs/design/manifest.json", JSON.stringify(manifest));
    expect(fixtureMessages(root)).toEqual([
      "entries[0] (DeskThing · desktop): status is implemented, fixture must point to an implementation screenshot source (gallery: / mobile-gallery: / desktop-native: / e2e: / manual:)",
      "entries[2] (IOSPlain · ios): status is not-started, fixture must not be set (gallery:thing); point it at the implementation once it exists",
    ]);
  });

  test("reports which record has a malformed fixture or a missing source", () => {
    const root = repo();
    const path = join(root, "docs/design/manifest.json");
    const setFixture = (value: string) => {
      const manifest = JSON.parse(readFileSync(path, "utf8"));
      manifest.entries[0].fixture = value;
      write(root, "docs/design/manifest.json", JSON.stringify(manifest));
      return fixtureMessages(root);
    };
    expect(setFixture("gallery")).toEqual([
      "entries[0] (DeskThing · desktop): fixture must be written as <gallery|mobile-gallery|desktop-native|e2e|manual>:<value> (got gallery)",
    ]);
    expect(setFixture("storefront:thing")).toEqual([
      "entries[0] (DeskThing · desktop): unknown fixture prefix storefront (available: gallery, mobile-gallery, desktop-native, e2e, manual) (got storefront:thing)",
    ]);
    expect(setFixture("gallery:ghost")).toEqual([
      expect.stringMatching(
        /^entries\[0\] \(DeskThing · desktop\): Web Gallery has no page with id ghost \(apps\/web\/src\/gallery\/catalog\.ts; available: thing\)$/,
      ),
    ]);
    expect(setFixture("mobile-gallery:Nope")).toEqual([
      expect.stringMatching(
        /^entries\[0\] \(DeskThing · desktop\): mobile Gallery has no component Nope \(apps\/mobile\/src\/dev\/gallery\/entries/,
      ),
    ]);
    expect(setFixture("e2e:tooling/tests/ghost.spec.ts#Thing case")).toEqual([
      "entries[0] (DeskThing · desktop): Playwright case file tooling/tests/ghost.spec.ts does not exist",
    ]);
    expect(setFixture("e2e:tooling/tests/thing.spec.ts#missing case")).toEqual([
      'entries[0] (DeskThing · desktop): tooling/tests/thing.spec.ts has no case titled "missing case"',
    ]);
    expect(setFixture("manual:ghost")).toEqual([
      expect.stringMatching(
        /^entries\[0\] \(DeskThing · desktop\): skill ghost does not exist \(\.agents\/skills/,
      ),
    ]);
  });

  const exceptionMessages = (root: string) =>
    checkDesign(root)
      .filter((problem) => problem.level === "error")
      .map((problem) => problem.message);

  test("fails when an exception has no reason, a malformed ticket, or no board state", () => {
    const root = repo();
    const manifest = JSON.parse(readFileSync(join(root, "docs/design/manifest.json"), "utf8"));
    manifest.entries[1].exceptions = [
      { state: { mode: "b" }, what: "no animation" },
      { state: { mode: "b" }, what: "no shadow", reason: " ", ticket: "#12" },
      { what: "no blur", reason: "waiting on token" },
    ];
    write(root, "docs/design/manifest.json", JSON.stringify(manifest));
    expect(exceptionMessages(root)).toEqual([
      "docs/design/manifest.json entries[1].exceptions[0].reason: an exception must give its reason (why the implementation cannot match the board)",
      "docs/design/manifest.json entries[1].exceptions[1].reason: an exception must give its reason (why the implementation cannot match the board)",
      "docs/design/manifest.json entries[1].exceptions[1].ticket: the ticket must be written as SIGO-<n>",
      "docs/design/manifest.json entries[1].exceptions[2].state: an exception must name the board state it covers",
    ]);
  });

  test("fails when an exception references a board state that does not exist or lies outside its record", () => {
    const root = repo((manifest) => {
      manifest.entries[1]!.exceptions = [
        { state: { size: "lg" }, what: "no animation", reason: "motion token" },
        { state: { mode: "c" }, what: "no shadow", reason: "shadow token" },
        { state: { mode: "a" }, what: "no blur", reason: "blur token" },
        { state: {}, what: "no border", reason: "border token" },
        { state: { open: "true" }, what: "no glow", reason: "glow token" },
      ];
    });
    expect(exceptionMessages(root)).toEqual([
      "entries[1] (DeskThing · web) exceptions[0]: state.size is not a state attribute of the board (options: mode, open)",
      "entries[1] (DeskThing · web) exceptions[1]: state.mode=c is not a value of the board (a / b)",
      "entries[1] (DeskThing · web) exceptions[2]: state mode=a covers no state of this record (mode=b, open=true / false)",
      "entries[1] (DeskThing · web) exceptions[3]: state is empty; name the board state the exception covers",
    ]);
  });

  test("a record on the board default (empty state) may register an exception with an empty state", () => {
    const root = repo((manifest) => {
      manifest.entries.push({
        board: "DeskThing",
        state: {},
        platform: "ios",
        target: {},
        status: "not-started",
        exceptions: [{ state: {}, what: "no blur", reason: "no native blur yet" }],
      });
    });
    expect(messages(root)).toEqual([]);
  });

  const RECORD_PATH = "docs/design/conformance-results.json";
  const recordResults = (root: string, results: object[]) =>
    write(root, RECORD_PATH, JSON.stringify({ version: 1, results }));
  const readManifestFile = (root: string) =>
    JSON.parse(readFileSync(join(root, "docs/design/manifest.json"), "utf8")) as Manifest;
  const result = (file: string, status: string, fixture = "gallery:thing") => ({
    board: "DeskThing",
    file,
    fixture,
    status,
  });

  test("records with conformance results get their status computed; records without keep theirs", () => {
    const root = repo();
    recordResults(root, [
      result("mode-a.dark.png", "pass"),
      result("mode-a.light.png", "over-threshold"),
    ]);
    expect(messages(root)).toEqual([
      "entries[0] (DeskThing · desktop): status is implemented, but its conformance results (1/2 passing) compute partial; run pnpm design:generate (status is not hand-maintained once results exist)",
      "docs/design/README.md section boards is out of sync with the manifest; run pnpm design:generate (do not edit by hand)",
    ]);

    generateDesign(root);
    expect(messages(root)).toEqual([]);
    expect(readManifestFile(root).entries.map((entry) => entry.status)).toEqual([
      "partial",
      "partial",
      "not-started",
    ]);
    const readme = readFileSync(join(root, "docs/design/README.md"), "utf8");
    expect(readme).toContain("| partial · conformance 1/2 |");
    expect(readme).toContain("| partial · exceptions 1 |");
    expect(readme).toContain("1 computed from conformance, 2 hand-maintained.");
    expect(readFileSync(join(root, "docs/design/export/DeskThing.spec.md"), "utf8")).toContain(
      "| mode=a | desktop | partial | 0 |",
    );

    recordResults(root, [result("mode-a.dark.png", "pass"), result("mode-a.light.png", "pass")]);
    generateDesign(root);
    expect(readManifestFile(root).entries[0]!.status).toBe("implemented");
    expect(readFileSync(join(root, "docs/design/README.md"), "utf8")).toContain(
      "| implemented · conformance 2/2 |",
    );
  });

  test("computed statuses are reproducible: generating twice from the same results writes the same files", () => {
    const root = repo();
    recordResults(root, [result("mode-a.light.png", "pass")]);
    generateDesign(root);
    const files = ["docs/design/manifest.json", "docs/design/README.md", RECORD_PATH];
    const first = files.map((file) => readFileSync(join(root, file), "utf8"));
    generateDesign(root);
    expect(files.map((file) => readFileSync(join(root, file), "utf8"))).toEqual(first);
    // One passing state and one without a compared result is partial, not implemented.
    expect(readManifestFile(root).entries[0]!.status).toBe("partial");
  });

  test("states covered by an exception are left out of the computation; stale results fail until regenerated", () => {
    const root = repo((manifest) => {
      manifest.entries[0]!.exceptions = [
        { state: { mode: "a" }, what: "no shadow", reason: "waiting on elevation token" },
      ];
    });
    recordResults(root, [
      result("mode-a.dark.png", "over-threshold"),
      result("mode-b__open-true.dark.png", "pass", "e2e:tooling/tests/thing.spec.ts#Thing case"),
    ]);
    expect(messages(root)).toEqual([
      `${RECORD_PATH} result DeskThing/mode-a.dark.png [gallery:thing] matches no compared manifest state (state, fixture, or exception changed); run pnpm design:generate to drop it`,
      `${RECORD_PATH} result DeskThing/mode-b__open-true.dark.png [e2e:tooling/tests/thing.spec.ts#Thing case] matches no compared manifest state (state, fixture, or exception changed); run pnpm design:generate to drop it`,
    ]);
    generateDesign(root);
    expect(messages(root)).toEqual([]);
    expect(JSON.parse(readFileSync(join(root, RECORD_PATH), "utf8")).results).toEqual([]);
    expect(readManifestFile(root).entries.map((entry) => entry.status)).toEqual([
      "implemented",
      "partial",
      "not-started",
    ]);
  });

  test("legacy deviations keep every state comparable and are dropped at the record's first conformance result", () => {
    const root = repo((manifest) => {
      manifest.entries[0]!.legacyDeviations = [
        { what: "no shadow", reason: "migrated hand note", ticket: "SIGO-9" },
      ];
    });
    expect(messages(root)).toEqual([]);
    const readme = () => readFileSync(join(root, "docs/design/README.md"), "utf8");
    expect(readme()).toContain("| implemented · legacy deviations 1 |");
    expect(readme()).toContain(
      "- Legacy: no shadow. Reason: migrated hand note (SIGO-9 · Desktop mode=a)",
    );

    recordResults(root, [
      result("mode-a.dark.png", "pass"),
      result("mode-a.light.png", "over-threshold"),
    ]);
    expect(messages(root)).toContain(
      "entries[0] (DeskThing · desktop): legacyDeviations are superseded by its conformance results (1/2 passing); run pnpm design:generate to drop them (register a gap the implementation cannot close as an exception)",
    );
    generateDesign(root);
    expect(messages(root)).toEqual([]);
    const entry = readManifestFile(root).entries[0]!;
    expect(entry.status).toBe("partial");
    expect(entry).not.toHaveProperty("legacyDeviations");
    expect(readme()).not.toContain("no shadow");
  });

  test("an unreadable conformance record is reported", () => {
    const root = repo();
    write(root, RECORD_PATH, JSON.stringify({ version: 1, results: [{ board: "DeskThing" }] }));
    expect(messages(root)[0]).toMatch(
      /^docs\/design\/conformance-results\.json results\[0\]\.file: /,
    );
  });

  test("reports field paths when the manifest does not match the schema", () => {
    const root = repo();
    const manifest = JSON.parse(readFileSync(join(root, "docs/design/manifest.json"), "utf8"));
    manifest.entries[0].platform = "watch";
    manifest.entries[2].status = "done";
    manifest.entries[2].extra = 1;
    write(root, "docs/design/manifest.json", JSON.stringify(manifest));
    const found = messages(root);
    expect(found).toHaveLength(3);
    expect(found[0]).toMatch(/^docs\/design\/manifest\.json entries\[0\]\.platform: /);
    expect(found[1]).toMatch(/^docs\/design\/manifest\.json entries\[2\]\.status: /);
    expect(found[2]).toMatch(/^docs\/design\/manifest\.json entries\[2\]: .*extra/);

    write(root, "docs/design/manifest.json", "{ not json");
    expect(messages(root)[0]).toMatch(/^docs\/design\/manifest\.json is not valid JSON/);
  });

  test("records invalid canvas.json as a problem instead of throwing", () => {
    const root = repo();
    write(root, "docs/design/canvas.json", "{ not json");
    expect(() => readBoards(root)).not.toThrow();
    expect(messages(root)).toContainEqual(
      expect.stringMatching(/^docs\/design\/canvas\.json is not valid JSON/),
    );
  });

  test("no notice when canvas stylesheets match the upload record; a changed generated stylesheet or a board referencing an old address only shows pending", () => {
    const root = repo();
    const sheetWarnings = () =>
      checkDesign(root)
        .filter((problem) => problem.check === "canvas-stylesheets")
        .map((problem) => `${problem.level} ${problem.message}`);
    expect(sheetWarnings()).toEqual([]);

    write(root, "docs/design/sigo-desk.css", ".sd-dark { --fg: #eee; }\n");
    const board = readFileSync(join(root, "docs/design/DeskThing.dc.html"), "utf8");
    write(
      root,
      "docs/design/DeskThing.dc.html",
      board.replace(
        "<title>",
        '<link rel="stylesheet" href="/_blob/ffffffffffffffffffffffffffffffff"><title>',
      ),
    );
    expect(messages(root).filter((message) => message.includes("stylesheet"))).toEqual([]);
    expect(sheetWarnings()).toEqual([
      expect.stringMatching(
        /^warning docs\/design\/sigo-desk\.css differs from the version uploaded to the canvas \(pending\).*re-upload.*canvas-stylesheets\.json/,
      ),
      expect.stringMatching(
        /^warning DeskThing\.dc\.html references \/_blob\/f{32}, which is not the current address of any stylesheet/,
      ),
    ]);
  });

  test("fails when the stylesheet upload record is missing, malformed, or points at a missing stylesheet", () => {
    const root = repo();
    rmSync(join(root, CANVAS_STYLESHEETS_PATH));
    expect(messages(root)).toContain(`Missing ${CANVAS_STYLESHEETS_PATH}`);

    write(root, CANVAS_STYLESHEETS_PATH, JSON.stringify({ sheets: [{ path: "x" }] }));
    expect(messages(root)).toContainEqual(
      expect.stringMatching(/^docs\/design\/canvas-stylesheets\.json sheets\[0\]\.uploaded: /),
    );

    write(
      root,
      CANVAS_STYLESHEETS_PATH,
      stylesheetRecord(hashSource(DESK_SHEET), "docs/design/gone.css"),
    );
    expect(messages(root)).toContain(
      `${CANVAS_STYLESHEETS_PATH} records stylesheet docs/design/gone.css, which does not exist`,
    );
  });

  test("fails after hand-editing the generated index or exceptions section, passes after regenerating", () => {
    const root = repo();
    const path = join(root, "docs/design/README.md");
    const generated = readFileSync(path, "utf8");
    expect(generated).toContain("| [Desktop · Thing](./DeskThing.dc.html) | mode=a | Desktop |");
    expect(generated).toContain(
      "- no animation. Reason: waiting on motion token (SIGO-7 · Web mode=b)",
    );

    writeFileSync(path, generated.replace("no animation", "no transition"));
    expect(messages(root)).toEqual([
      "docs/design/README.md section exceptions is out of sync with the manifest; run pnpm design:generate (do not edit by hand)",
    ]);
    writeFileSync(path, generated.replace("| partial", "| implemented"));
    expect(messages(root)).toEqual([
      "docs/design/README.md section boards is out of sync with the manifest; run pnpm design:generate (do not edit by hand)",
    ]);
    // Changing only table alignment whitespace does not count as a hand edit; alignment is left to oxfmt.
    writeFileSync(path, generated.replaceAll(" | ", "   |   "));
    expect(messages(root)).toEqual([]);

    generateDesign(root);
    expect(messages(root)).toEqual([]);
  });

  test("checks can be appended: custom check problems carry the check name", () => {
    const root = repo();
    const extra = { name: "extra", run: () => ["board contains literal color #fff"] };
    expect(
      checkDesign(root, [...DESIGN_CHECKS, extra]).filter((problem) => problem.level === "error"),
    ).toEqual([{ check: "extra", message: "board contains literal color #fff", level: "error" }]);
  });

  test("each board exports spec.md: hash, states, component, tokens, structure and all copy", () => {
    const root = repo();
    const spec = readFileSync(join(root, "docs/design/export/DeskThing.spec.md"), "utf8");
    expect(spec).toMatch(/^- Source hash: `sha256:[0-9a-f]{16}`$/m);
    expect(spec).toContain('| `mode` | enum | a / b | "a" |');
    expect(spec).toContain("| mode=b, open=true / false | web | partial | 1 |");
    expect(spec).toContain(
      "| mode=b, open=false | light | `DeskThing/mode-b__open-false.light.png` |",
    );
    expect(spec).toContain("- **IOSPlain** (theme={{theme}})");
    expect(spec).toContain("`--fg`, `--fg-muted`, `--surface-card`");
    expect(spec).toContain(
      "Variables defined in the board itself (should move into design-tokens): `--local-bg`",
    );
    expect(spec).toContain(
      [
        "- section aria-label=“Thing panel”",
        "  - h1 “Title text”",
        "  - p “See PR #128 discussion”",
        "  - svg",
        "  - if `{{open}}`",
        "    - button aria-label=“Close panel” type=“button” “Close”",
        "  - each `{{rows}}` as `r` “{{r.label}}”",
        "  - component **IOSPlain**",
      ].join("\n"),
    );
    for (const copy of [
      "Thing panel",
      "Title text",
      "Close panel",
      "Close",
      "Hint in script",
      "Inbox",
    ]) {
      expect(spec).toContain(`- “${copy}”`);
    }
    for (const notCopy of ["color: var(--fg-muted);", "keys", "{{r.label}}"]) {
      expect(spec.split("## Copy")[1]).not.toContain(`- “${notCopy}”`);
    }
    const plain = readFileSync(join(root, "docs/design/export/IOSPlain.spec.md"), "utf8");
    expect(plain).toContain("- Theme: fixed appearance (the board has no theme attribute)");
    expect(plain).toContain("| default | fixed | `IOSPlain/default.fixed.png` |");
  });

  test("fails when the board source changes without re-exporting, passes after re-exporting", () => {
    const root = repo();
    const path = join(root, "docs/design/DeskThing.dc.html");
    writeFileSync(path, readFileSync(path, "utf8").replace("Title text", "New title"));
    expect(messages(root)).toEqual([
      expect.stringMatching(
        /^docs\/design\/export\/DeskThing\.spec\.md records source hash sha256:\w+, which does not match the current sha256:\w+ of DeskThing\.dc\.html: the board changed without re-exporting/,
      ),
    ]);
    generateDesign(root);
    expect(messages(root)).toEqual([]);
    expect(readFileSync(join(root, "docs/design/export/DeskThing.spec.md"), "utf8")).toContain(
      "- h1 “New title”",
    );
  });

  test("fails when spec.md is hand-edited, missing, or left over for a removed board", () => {
    const root = repo();
    const path = join(root, "docs/design/export/DeskThing.spec.md");
    writeFileSync(path, readFileSync(path, "utf8").replace("Title text", "hand-edit"));
    rmSync(join(root, "docs/design/export/IOSPlain.spec.md"));
    write(root, "docs/design/export/Ghost.spec.md", "# old board\n");
    expect(messages(root)).toEqual([
      "docs/design/export/DeskThing.spec.md does not match the result generated from the board source or manifest (hand-edited, or the manifest changed); run pnpm design:generate to re-export (do not edit by hand)",
      "Missing docs/design/export/IOSPlain.spec.md, run pnpm design:generate to re-export",
      "docs/design/export/Ghost.spec.md has no matching board; run pnpm design:generate to re-export",
    ]);
    generateDesign(root);
    expect(messages(root)).toEqual([]);
  });

  test("fails when a board writes literal colors; #128 in copy and url(#fade) do not count", () => {
    const root = repo();
    const path = join(root, "docs/design/DeskThing.dc.html");
    const source = readFileSync(path, "utf8");
    writeFileSync(
      path,
      source
        .replace(
          "</section>",
          '<span style="color: #FFF; border: 1px solid rgba(0, 0, 0, .1)">x</span>\n</section>',
        )
        .replace("mode: 'keys'", "mode: 'keys', bg: 'white'"),
    );
    generateDesign(root);
    expect(messages(root)).toEqual([
      "DeskThing.dc.html uses literal color #fff (line 14): use the var(--…) generated by design-tokens",
      "DeskThing.dc.html uses literal color rgba(0,0,0,.1) (line 14): use the var(--…) generated by design-tokens",
      "DeskThing.dc.html uses literal color white (line 21): use the var(--…) generated by design-tokens",
    ]);
  });

  test("fails when a Desk board writes literal radii; var(--radius-*) and 0 do not count, iOS boards are not checked", () => {
    const root = repo();
    const path = join(root, "docs/design/DeskThing.dc.html");
    const source = readFileSync(path, "utf8");
    writeFileSync(
      path,
      source
        .replace(
          "</section>",
          '<span style="border-radius: 6px">x</span><span style="border-radius: var(--radius-card)">y</span><span style="border-top-left-radius: 0">z</span>\n</section>',
        )
        .replace("mode: 'keys'", "mode: 'keys', pill: 'height: 4px; border-radius: 999px;'"),
    );
    write(
      root,
      "docs/design/IOSPlain.dc.html",
      IOS_PLAIN.replace(
        '<article class="{{cls}}">',
        '<article class="{{cls}}" style="border-radius: 22px">',
      ),
    );
    generateDesign(root);
    expect(messages(root)).toEqual([
      "DeskThing.dc.html line 14 uses literal radius 6px: use var(--radius-panel|card|row|inner|bubble|tile|capsule)",
      "DeskThing.dc.html line 21 uses literal radius 999px: use var(--radius-panel|card|row|inner|bubble|tile|capsule)",
    ]);
  });

  test("Brand boards draw the mark itself; fixed colors are not checked against theme tokens", () => {
    const root = repo();
    write(
      root,
      "docs/design/BrandMark.dc.html",
      `<section aria-label="Mark" style="background: #000000"><svg><path fill="#5B63F0" d="M0 0"/></svg></section>\n<script type="text/x-dc" data-dc-script ${props({ $preview: {} })}></script>`,
    );
    const canvas = JSON.parse(readFileSync(join(root, "docs/design/canvas.json"), "utf8"));
    canvas.boards["BrandMark.dc.html"] = { title: "Brand · Mark" };
    write(root, "docs/design/canvas.json", JSON.stringify(canvas));
    const manifest = JSON.parse(readFileSync(join(root, "docs/design/manifest.json"), "utf8"));
    manifest.entries.push({
      board: "BrandMark",
      state: {},
      platform: "web",
      target: {},
      status: "not-started",
    });
    write(root, "docs/design/manifest.json", JSON.stringify(manifest, null, 2));
    generateDesign(root);
    expect(messages(root)).toEqual([]);
  });

  test("legacy literal colors in the baseline may only shrink: exceeding the baseline fails, and after clearing, the baseline must be tightened", () => {
    const root = repo();
    const path = join(root, "docs/design/DeskThing.dc.html");
    const source = readFileSync(path, "utf8");
    const span = '<span style="color: #fff">x</span>\n</section>';
    writeFileSync(path, source.replace("</section>", span + span.replace("</section>", "")));
    generateDesign(root);
    writeLiteralBaseline(root, { DeskThing: { "#fff": 1 } });
    expect(messages(root)).toEqual([
      "DeskThing.dc.html uses literal color #fff (line 14, 15, baseline allows only 1): use the var(--…) generated by design-tokens",
    ]);

    writeFileSync(path, source);
    generateDesign(root);
    expect(messages(root)).toEqual([
      "DeskThing.dc.html literal color #fff is down to 0, but the baseline still records 1: run pnpm design:baseline to tighten docs/design/literal-colors.baseline.json",
    ]);
    // Tightening only shrinks: even if the current boards added more, they are not pulled into the baseline.
    expect(shrinkLiteralBaseline(root, { DeskThing: { "#fff": 3, "#000": 1 } }).boards).toEqual({
      DeskThing: { "#fff": 1 },
    });
    expect(shrinkLiteralBaseline(root, {}).boards).toEqual({});
    expect(messages(root)).toEqual([]);
  });

  test("every expected state of every board can be expanded locally", () => {
    const root = repo();
    expect(messages(root)).toEqual([]);
    const html = renderBoard(boardLoader(root), "DeskThing", {
      mode: "b",
      open: "true",
      theme: "light",
    });
    expect(html.lang).toBe("en-US");
    expect(html.body).toContain('class="sd-light"');
    expect(html.body).toContain('aria-label="Close panel"');
    expect(html.body).toContain("<span>One row</span>");
    expect(html.body).toContain(
      '<dc-import data-name="IOSPlain"><article class="card light">Card</article></dc-import>',
    );
    expect(html.missing).toEqual([]);
    expect(renderBoard(boardLoader(root), "DeskThing", { open: "false" }).body).not.toContain(
      "Close panel",
    );
  });

  test("fails when a template references names not in scope, the script errors, or a missing board is referenced", () => {
    const root = repo();
    const path = join(root, "docs/design/DeskThing.dc.html");
    const source = readFileSync(path, "utf8");
    writeFileSync(path, source.replace("{{r.label}}", "{{r.label}}{{lable}}"));
    generateDesign(root);
    expect(messages(root)).toEqual([
      "DeskThing.dc.html template references names not in scope: DeskThing:lable; check the spelling, or return it from renderVals()",
    ]);
    writeFileSync(
      path,
      source.replace("const theme = this.props.theme;", "const theme = this.props.nope.x;"),
    );
    generateDesign(root);
    expect(messages(root)).toEqual([
      expect.stringMatching(
        /^DeskThing\.dc\.html \(mode-a\.dark\.png\) failed to render: DeskThing\.dc\.html renderVals\(\) failed: /,
      ),
    ]);
    // The canvas only calls renderVals(); a board written with render() is blank on the canvas
    writeFileSync(path, source.replace("renderVals() {", "render() {"));
    generateDesign(root);
    expect(messages(root)).toEqual([
      "DeskThing.dc.html (mode-a.dark.png) failed to render: DeskThing.dc.html puts its template inputs in render(), but the canvas only accepts renderVals(): rename it",
    ]);
    writeFileSync(path, source.replace('name="IOSPlain"', 'name="Ghost"'));
    generateDesign(root);
    expect(messages(root)).toContain(
      'DeskThing.dc.html (mode-a.dark.png) failed to render: <dc-import name="Ghost"> cannot find Ghost.dc.html',
    );
  });

  test("boardNames option scopes design:check to the specified boards", () => {
    const root = repo();
    const iosPath = join(root, "docs/design/IOSPlain.dc.html");
    writeFileSync(iosPath, `${readFileSync(iosPath, "utf8")}<!-- changed -->\n`);

    expect(
      checkDesign(root, DESIGN_CHECKS, { boardNames: ["DeskThing"] }).filter(
        (problem) => problem.level === "error",
      ),
    ).toEqual([]);

    const iosProblems = checkDesign(root, DESIGN_CHECKS, { boardNames: ["IOSPlain"] }).filter(
      (problem) => problem.level === "error",
    );
    expect(iosProblems.map((problem) => problem.message)).toEqual([
      expect.stringContaining("docs/design/export/IOSPlain.spec.md"),
    ]);
  });
});
