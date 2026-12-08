import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import { checkDesign } from "./check.ts";
import { componentSpecs } from "./component-specs.ts";

// Each case builds a minimal repo in a temp directory: one shared-component board, one ordinary board, a token stylesheet, a component source file and its spec.
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function write(root: string, path: string, content: string) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

const BOARD_PROPS = {
  theme: { editor: "enum", options: ["dark", "light"], default: "dark" },
  status: { editor: "enum", options: ["idle", "busy"], default: "idle" },
  focused: { editor: "boolean", default: true },
  title: { editor: null },
  $preview: { width: 100, height: 100 },
};

const SPEC = `---
board: Card
component: apps/web/src/ui/card.tsx#Card
---

# Card

## Structure

Header plus body.

## Variants

None.

## States

- \`status\`: idle / busy
- \`focused\`: true / false

## Props mapping

| Board | Code | Note |
| --- | --- | --- |
| \`status\` | \`status\` | Same name |
| \`focused\` | \`focused\` | Same name |
| \`title\` | \`title\` | Same name |

## Tokens

- \`surface-card\`: surface
- \`elevation-lift\`: focus shadow

## Accessibility

\`section\` has \`aria-label\`.

## Do not

- Do not write literal colors.
`;

function repo(spec: string | null = SPEC) {
  const root = mkdtempSync(join(tmpdir(), "component-specs-"));
  roots.push(root);
  write(
    root,
    "docs/design/Card.dc.html",
    `<div data-props='${JSON.stringify(BOARD_PROPS)}'></div>`,
  );
  write(root, "docs/design/DeskPage.dc.html", `<div data-props='{}'></div>`);
  write(
    root,
    "docs/design/canvas.json",
    JSON.stringify({
      boards: {
        "Card.dc.html": { title: "Component · Card" },
        "DeskPage.dc.html": { title: "Desktop · Page" },
      },
    }),
  );
  write(
    root,
    "packages/design-tokens/src/theme.css",
    ":root {\n  --color-surface-card: #fff;\n  --elevation-lift: none;\n}\n",
  );
  write(root, "apps/web/src/ui/card.tsx", "export function Card() {}\n");
  if (spec !== null) write(root, "apps/web/src/ui/card.spec.md", spec);
  return root;
}

const messages = (root: string) =>
  checkDesign(root, [componentSpecs]).map((problem) => problem.message);

describe("component spec check", () => {
  test("complete spec consistent with board, tokens and code passes", () => {
    expect(messages(repo())).toEqual([]);
  });

  test("fails when a shared-component board has no spec", () => {
    expect(messages(repo(null))).toEqual([
      "Shared components board Card.dc.html has no component spec (write board: Card in a *.spec.md)",
    ]);
  });

  test("fails when the spec lists a token that does not exist", () => {
    const root = repo(SPEC.replace("`elevation-lift`", "`elevation-float`"));
    expect(messages(root)).toEqual([
      "apps/web/src/ui/card.spec.md: token elevation-float is not in design-tokens",
    ]);
  });

  test("fails when spec states differ from the board data-props", () => {
    const root = repo(
      SPEC.replace("- `status`: idle / busy", "- `status`: idle / busy / done").replace(
        "- `focused`: true / false\n",
        "- `size`: sm / lg\n",
      ),
    );
    expect(messages(root)).toEqual([
      "apps/web/src/ui/card.spec.md: state status is idle / busy / done, but the board has idle / busy",
      'apps/web/src/ui/card.spec.md: "## States" is missing board state focused (true / false)',
      "apps/web/src/ui/card.spec.md: state size is not a state attribute of board Card.dc.html",
    ]);
  });

  test("fails when the Props mapping table misses a board attribute or lists one that does not exist", () => {
    const root = repo(
      SPEC.replace("| `title` | `title` | Same name |", "| `heading` | `title` | Rename |"),
    );
    expect(messages(root)).toEqual([
      'apps/web/src/ui/card.spec.md: "## Props mapping" is missing board attribute title',
      "apps/web/src/ui/card.spec.md: heading in Props mapping is not a board attribute",
    ]);
  });

  test("fails when a template field is missing or the component export does not exist", () => {
    const root = repo(
      SPEC.replace("## Do not\n\n- Do not write literal colors.\n", "").replace(
        "#Card",
        "#CardBox",
      ),
    );
    expect(messages(root)).toEqual([
      'apps/web/src/ui/card.spec.md: missing "## Do not"',
      "apps/web/src/ui/card.spec.md: apps/web/src/ui/card.tsx does not export CardBox",
    ]);
  });

  test("a spec for a component without code yet lives in the pending directory and may omit component", () => {
    const root = repo(null);
    write(
      root,
      "docs/design-system/components/Card.spec.md",
      SPEC.replace("component: apps/web/src/ui/card.tsx#Card\n", ""),
    );
    expect(messages(root)).toEqual([]);
    write(
      root,
      "apps/web/src/ui/card.spec.md",
      SPEC.replace("component: apps/web/src/ui/card.tsx#Card\n", ""),
    );
    expect(messages(root)).toEqual([
      "apps/web/src/ui/card.spec.md: a spec next to a component must set component: <repo-relative path>#<export name>",
    ]);
  });
});
