import { describe, expect, test } from "vitest";

import {
  checkDocsReferences,
  documentReferences,
  expandBraces,
  normalizePathToken,
} from "./docs-references.mjs";

describe("docs reference guard", () => {
  test("extracts paths and pnpm scripts from code spans and fences, not prose", () => {
    const text = [
      "Run `pnpm check:affected` and read `docs/agents/acceptance.md:12`.",
      "Prose mentions pnpm downloads and apps/missing.ts without code.",
      "```sh",
      "pnpm --filter @sigo/desktop package:automation",
      "bash apps/desktop/scripts/verify-nsh-bundle.sh --app <Sigo app>",
      "```",
    ].join("\n");
    expect(documentReferences(text)).toEqual([
      { line: 1, kind: "pnpm", selector: null, script: "check:affected" },
      { line: 1, kind: "path", path: "docs/agents/acceptance.md" },
      { line: 4, kind: "pnpm", selector: "@sigo/desktop", script: "package:automation" },
      { line: 5, kind: "path", path: "apps/desktop/scripts/verify-nsh-bundle.sh" },
    ]);
  });

  test("normalizes placeholders, anchors, and braces", () => {
    expect(normalizePathToken("`docs/design/export/<Board>/x.png`".slice(1, -1))).toBe(
      "docs/design/export/*/x.png",
    );
    expect(normalizePathToken("docs/design/decisions/NNNN-*.md")).toBe(
      "docs/design/decisions/*-*.md",
    );
    expect(normalizePathToken("./README.md")).toBeNull();
    expect(normalizePathToken("$ROOT/probe.sock")).toBeNull();
    expect(expandBraces("apps/{web,mobile}/src/ui")).toEqual([
      "apps/web/src/ui",
      "apps/mobile/src/ui",
    ]);
  });

  test("reports removed files, unknown scripts, and wrong package scripts", () => {
    const docs = {
      "docs/agents/sample.md": [
        "`apps/desktop/src/account.ts` and `apps/{web,host-daemon}/src`",
        "`pnpm test:desktop:switch` then `pnpm --filter @sigo/desktop test:switch`",
        "`pnpm --filter @sigo/nope build` and `pnpm exec playwright test`",
        "`apps/web/dist/index.html` is build output; `pnpm ship:ios` runs in apps/mobile.",
      ].join("\n"),
    };
    expect(
      checkDocsReferences({ files: Object.keys(docs), allowlist: [], readText: (f) => docs[f] }),
    ).toEqual([
      "docs/agents/sample.md:2: `pnpm test:desktop:switch` names no script in any workspace package.json",
      "docs/agents/sample.md:2: `pnpm @sigo/desktop test:switch` names no script in apps/desktop/package.json",
      "docs/agents/sample.md:3: unknown pnpm package selector in `pnpm @sigo/nope build`",
      "docs/agents/sample.md:1: `apps/desktop/src/account.ts` does not exist",
      "docs/agents/sample.md:1: `apps/{web,host-daemon}/src` does not exist",
    ]);
  });

  test("resolves a trailing globstar by its directory", () => {
    const docs = {
      "docs/agents/sample.md":
        "`apps/desktop/**` `contexts/*/src/**` `apps/gone/**` `apps/*/gone/**`",
    };
    expect(
      checkDocsReferences({ files: Object.keys(docs), allowlist: [], readText: (f) => docs[f] }),
    ).toEqual([
      "docs/agents/sample.md:1: `apps/gone/**` does not exist",
      "docs/agents/sample.md:1: `apps/*/gone/**` does not exist",
    ]);
  });

  test("allowlisted references pass and stale allowlist entries fail", () => {
    const docs = { "docs/agents/sample.md": "`apps/example-only/README.md`" };
    const readText = (f) => docs[f];
    const entry = { file: "docs/agents/sample.md", reason: "illustrative example" };
    expect(
      checkDocsReferences({
        files: Object.keys(docs),
        allowlist: [{ ...entry, ref: "apps/example-only/README.md" }],
        readText,
      }),
    ).toEqual([]);
    expect(
      checkDocsReferences({
        files: Object.keys(docs),
        allowlist: [
          { ...entry, ref: "apps/example-only/README.md" },
          { ...entry, ref: "apps/gone.ts" },
        ],
        readText,
      }),
    ).toEqual(["docs/agents/sample.md: stale docs-references allowlist entry `apps/gone.ts`"]);
  });
});
