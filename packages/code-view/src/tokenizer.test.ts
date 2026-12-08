import { describe, expect, test, vi } from "vitest";

import { createCodeViewJsEngine } from "./js-engine.ts";
import { resolveCodeLanguage } from "./languages.ts";
import { createCodeHighlighter, tokenizePlainText } from "./tokenizer.ts";

describe("language resolution", () => {
  test("resolves canonical Shiki languages from file paths, special filenames, and fenced code info strings", () => {
    expect(resolveCodeLanguage("apps/web/src/features/workbench/workspace-layout.tsx")).toBe("tsx");
    expect(resolveCodeLanguage("packages/code-view/src/index.ts")).toBe("typescript");
    expect(resolveCodeLanguage("scripts/build.mjs")).toBe("javascript");
    expect(resolveCodeLanguage("GLOSSARY.md")).toBe("markdown");
    expect(resolveCodeLanguage("Dockerfile")).toBe("dockerfile");
    expect(resolveCodeLanguage("Makefile")).toBe("makefile");
    expect(resolveCodeLanguage("ts")).toBe("typescript");
    expect(resolveCodeLanguage("bash")).toBe("shellscript");
    expect(resolveCodeLanguage("yml")).toBe("yaml");
    expect(resolveCodeLanguage("rs")).toBe("rust");
    expect(resolveCodeLanguage("py")).toBe("python");
    expect(resolveCodeLanguage("unknown.xyz")).toBeNull();
    expect(resolveCodeLanguage("")).toBeNull();
  });
});

describe("Shiki 4 core tokenizer with injected regex engine and CSS-variables theme", () => {
  test("tokenizePlainText produces synchronous plain tokens without needing an engine", () => {
    expect(tokenizePlainText("const a = 1;\nconst b = 2;\n")).toEqual([
      [{ text: "const a = 1;", role: "plain" }],
      [{ text: "const b = 2;", role: "plain" }],
    ]);
    expect(tokenizePlainText("")).toEqual([]);
  });

  test("highlights TypeScript TSX via injected JS regex engine, loading grammars lazily on demand", async () => {
    const highlighter = createCodeHighlighter({
      engine: createCodeViewJsEngine,
    });

    try {
      expect(highlighter.getLoadedLanguages()).toEqual([]);

      const code = [
        "import { useState } from 'react';",
        "// Comment line",
        "export function Demo({ count }: { count: number }) {",
        "  const [value] = useState(42);",
        '  return <button className="primary">{count + value}</button>;',
        "}",
      ].join("\n");

      const result = await highlighter.tokenize(code, "Demo.tsx");
      expect(result.degraded).toBe(false);
      expect(result.language).toBe("tsx");
      expect(highlighter.getLoadedLanguages()).toEqual(["tsx"]);
      expect(result.lines).toHaveLength(6);

      // Reconstructed text matches original source verbatim on every line.
      expect(result.lines.map((line) => line.map((t) => t.text).join(""))).toEqual(
        code.split("\n"),
      );

      // Verify semantic token roles emitted via CSS-variables theme.
      const roles = new Set(result.lines.flatMap((line) => line.map((token) => token.role)));
      expect(roles.has("keyword")).toBe(true);
      expect(roles.has("string")).toBe(true);
      expect(roles.has("comment")).toBe(true);
      expect(roles.has("number")).toBe(true);

      // Comment line carries comment role and italic styling.
      const commentToken = result.lines[1]?.find((token) => token.text.includes("Comment"));
      expect(commentToken?.role).toBe("comment");
      expect(commentToken?.italic).toBe(true);

      // Loading a second language loads only that language lazily.
      const jsonResult = await highlighter.tokenize('{"ok": true, "n": 3}', "config.json");
      expect(jsonResult.degraded).toBe(false);
      expect(jsonResult.language).toBe("json");
      expect(highlighter.getLoadedLanguages()).toEqual(["tsx", "json"]);
    } finally {
      highlighter.dispose();
    }
  });

  test("degrades gracefully to plain text without throwing when regex engine is missing", async () => {
    const highlighter = createCodeHighlighter({ engine: null });
    try {
      const result = await highlighter.tokenize("const a = 1;\n", "file.ts");
      expect(result.degraded).toBe(true);
      expect(result.reason).toBe("no-engine");
      expect(result.language).toBe("typescript");
      expect(result.lines).toEqual([[{ text: "const a = 1;", role: "plain" }]]);
    } finally {
      highlighter.dispose();
    }
  });

  test("degrades gracefully to plain text without throwing when regex engine factory throws", async () => {
    const highlighter = createCodeHighlighter({
      engine: () => {
        throw new Error("simulated native engine failure");
      },
    });
    try {
      const result = await highlighter.tokenize("export const ok = true;", "ok.ts");
      expect(result.degraded).toBe(true);
      expect(result.reason).toBe("engine-error");
      expect(result.lines).toEqual([[{ text: "export const ok = true;", role: "plain" }]]);
    } finally {
      highlighter.dispose();
    }
  });

  test("degrades gracefully to plain text when grammar loader fails", async () => {
    const failingLoader = vi.fn(async () => {
      throw new Error("network chunk failed");
    });
    const highlighter = createCodeHighlighter({
      engine: createCodeViewJsEngine,
      loadLanguage: failingLoader,
    });
    try {
      const result = await highlighter.tokenize("const x = 1;", "app.ts");
      expect(failingLoader).toHaveBeenCalledWith("typescript");
      expect(result.degraded).toBe(true);
      expect(result.reason).toBe("grammar-error");
      expect(result.lines).toEqual([[{ text: "const x = 1;", role: "plain" }]]);
    } finally {
      highlighter.dispose();
    }
  });

  test("returns plain text without loading any grammar for unsupported languages", async () => {
    const loader = vi.fn(async () => null);
    const highlighter = createCodeHighlighter({
      engine: createCodeViewJsEngine,
      loadLanguage: loader,
    });
    try {
      const result = await highlighter.tokenize("plain log line\n", "notes.txt");
      expect(loader).not.toHaveBeenCalled();
      expect(result.degraded).toBe(true);
      expect(result.reason).toBe("unsupported-language");
      expect(result.language).toBeNull();
      expect(result.lines).toEqual([[{ text: "plain log line", role: "plain" }]]);
    } finally {
      highlighter.dispose();
    }
  });
});
