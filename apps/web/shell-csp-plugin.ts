import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";

import type { Plugin } from "vite";

import { buildHome } from "./home/build.ts";

const INLINE_SCRIPT = /<script(?<attrs>(?:\s[^>]*)?)>(?<body>[\s\S]*?)<\/script\s*>/gi;

/**
 * The rewritten shell must satisfy CSP: every `<script>` opening tag has `src`, there is no inline content between tags, and no tag has `on*=` inline event attributes.
 * Inspects only the opening tag (`<script\b[^>]*>`): any edge case missed by the rewrite regex (such as `>` inside attribute values, uppercase tags, or single-quoted attributes)
 * fails here due to missing `src` or non-empty body, halting the build instead of shipping inline scripts.
 */
export function assertShellScriptsExternal(html: string): void {
  for (const [tag] of html.matchAll(/<script\b[^>]*>/gi)) {
    if (!/\ssrc\s*=/i.test(tag)) throw new Error(`SPA 壳里还有内联脚本：${tag.slice(0, 120)}`);
  }
  for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)) {
    if (match[1]?.trim()) throw new Error(`SPA 壳的外链脚本带了内容：${match[0].slice(0, 120)}`);
  }
  const handler = /<[a-z][^>]*\son[a-z]+\s*=/i.exec(html);
  if (handler) throw new Error(`SPA 壳里有内联事件属性：${handler[0].slice(0, 120)}`);
}

/**
 * Externalizes inline scripts emitted by Start in the SPA shell `index.html` (dehydrated router data, stream boundary cleanup) into same-origin script files.
 *
 * Both the static site (`public/_headers`) and the desktop workbench enforce CSP `script-src 'self'` without allowing inline scripts;
 * prerendering happens at build time when no runtime nonce can be issued, so the output is rewritten after Start prerenders.
 * Scripts locate themselves via `document.currentScript`, which works identically for external classic scripts.
 *
 * Inline scripts execute synchronously during parsing, always before the entry module; once externalized they must download, so an `async` entry module
 * could start hydrating before a trailing shell script (whose stream boundary cleanup removes itself) runs, leaving an extra node during hydration.
 * Therefore `async` is also stripped from entry module scripts so they defer until after document parsing and run after all synchronous scripts, restoring inline execution order.
 */
export function externalizeShellScripts(): Plugin {
  return {
    name: "sigo:externalize-shell-scripts",
    apply: "build",
    // Start prerenders index.html in the buildApp post phase of an `enforce: "post"` plugin; this plugin is also post and ordered after it.
    enforce: "post",
    buildApp: {
      order: "post",
      async handler(builder) {
        const client = builder.environments["client"];
        if (!client) throw new Error("缺少 client 构建环境。");
        const outDir = resolve(client.config.root, client.config.build.outDir);
        const shellPath = join(outDir, "index.html");
        const html = await readFile(shellPath, "utf8");
        const files = new Map<string, string>();
        const rewritten = html.replaceAll(INLINE_SCRIPT, (tag, attrs = "", body = "") => {
          if (/\ssrc\s*=/i.test(attrs) || !body.trim()) return tag;
          const name = `assets/shell-${createHash("sha256").update(body).digest("hex").slice(0, 10)}.js`;
          files.set(name, body);
          return `<script${attrs} src="/${name}"></script>`;
        });
        const ordered = rewritten.replaceAll(
          /<script(?=[^>]*\stype=["']?module\b)([^>]*?)\sasync(?:=(?:""|''))?([^>]*)>/gi,
          "<script$1$2>",
        );
        assertShellScriptsExternal(ordered);
        await Promise.all(
          [...files].map(([name, body]) => writeFile(join(outDir, name), body, "utf8")),
        );
        const htmlOut =
          process.env["VITE_SIGO_OFFICIAL_RELEASE"] === "1" && basename(outDir) !== "dist-desktop"
            ? await buildHome(outDir, ordered)
            : ordered;
        await writeFile(shellPath, htmlOut, "utf8");
      },
    },
  };
}
