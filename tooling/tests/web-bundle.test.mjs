import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cwd } from "node:process";

import { test, vi } from "vitest";

import { findWebWorkbench } from "../../apps/desktop/scripts/check-no-web-workbench.mjs";
import { assertShellScriptsExternal } from "../../apps/web/shell-csp-plugin.ts";

// Reads much of the repository, which takes longer than the default 5 s on a busy computer.
vi.setConfig({ testTimeout: 60_000 });

// Read the Vite manifest produced by `pnpm build`; `pnpm test` builds first and then runs vitest.
const dist = resolve(cwd(), "apps/web/dist");
const manifestPath = resolve(dist, ".vite/manifest.json");

function readManifest() {
  assert.ok(
    existsSync(manifestPath),
    "缺少 apps/web/dist/.vite/manifest.json，先运行 pnpm build。",
  );
  return JSON.parse(readFileSync(manifestPath, "utf8"));
}

test("motion feature bundle loads only via dynamic import and stays out of initial chunks", () => {
  const manifest = readManifest();
  const entryKey = Object.keys(manifest).find((key) => manifest[key]?.isEntry);
  assert.ok(entryKey, "manifest is missing an entry chunk");

  // Walk the full static initial chunk graph (entry + transitive static imports), because Rolldown
  // splits shared UI/motion modules imported by both the root shell and lazy route chunks.
  const initialChunks = new Set();
  const dynamicImports = new Set();
  const queue = [entryKey];
  while (queue.length > 0) {
    const key = queue.pop();
    if (!key || initialChunks.has(key) || !manifest[key]) continue;
    initialChunks.add(key);
    for (const imported of manifest[key].imports ?? []) queue.push(imported);
    for (const dynamic of manifest[key].dynamicImports ?? []) dynamicImports.add(dynamic);
  }

  const features = "src/ui/motion/features.ts";
  assert.ok(manifest[features], "motion feature bundle must be emitted as its own chunk");
  assert.ok(
    dynamicImports.has(features),
    "initial chunk graph should reference motion features via dynamic import",
  );
  assert.ok(
    !initialChunks.has(features),
    "motion feature bundle must not be statically imported by initial chunks",
  );

  // `dragSnapToOrigin` only appears in domMax drag features, confirming feature code was not bundled into any initial chunk.
  const featuresCode = readFileSync(resolve(dist, manifest[features].file), "utf8");
  assert.ok(featuresCode.includes("dragSnapToOrigin"));
  for (const key of initialChunks) {
    const chunkCode = readFileSync(resolve(dist, manifest[key].file), "utf8");
    assert.ok(
      !chunkCode.includes("dragSnapToOrigin"),
      `initial chunk ${key} unexpectedly bundled domMax feature code`,
    );
  }
});

test("生产构建不含组件 Gallery 路由与 fixture（SIGO-136）", () => {
  const manifest = readManifest();
  const galleryModules = Object.keys(manifest).filter(
    (source) => source === "gallery.html" || source.startsWith("src/gallery/"),
  );
  assert.deepEqual(galleryModules, [], "Gallery 模块进了生产 manifest");
  assert.ok(!existsSync(resolve(dist, "gallery.html")), "生产 dist 里出现 gallery.html");

  // Marker literals from fixture and Gallery pages must not appear in any production asset.
  const markers = ["data-gallery-entry", "2026-11-20T09:30:00+08:00"];
  const textAssets = readdirSync(resolve(dist, "assets")).filter((file) =>
    /\.(?:js|css)$/.test(file),
  );
  for (const file of textAssets) {
    const code = readFileSync(resolve(dist, "assets", file), "utf8");
    for (const marker of markers) {
      assert.ok(!code.includes(marker), `${file} 含 Gallery 标记 ${marker}`);
    }
  }
});

test("the production build has no terminal engine test page, and pages without a terminal load no wasm", () => {
  const manifest = readManifest();
  const testPage = Object.keys(manifest).filter(
    (source) => source === "terminal-engine.html" || source.startsWith("src/terminal-engine/"),
  );
  assert.deepEqual(testPage, []);
  assert.ok(!existsSync(resolve(dist, "terminal-engine.html")));

  // Chunks that a page loads before it asks for more: the entry and its static imports.
  const initial = new Set(Object.keys(manifest).filter((key) => manifest[key].isEntry));
  assert.ok(initial.size > 0, "manifest is missing an entry chunk");
  for (const key of initial) for (const next of manifest[key].imports ?? []) initial.add(next);
  for (const key of initial) {
    const { file, assets = [] } = manifest[key];
    assert.deepEqual(
      [file, ...assets].filter((name) => name.endsWith(".wasm")),
      [],
      `${key} loads wasm`,
    );
    assert.doesNotMatch(readFileSync(resolve(dist, file), "utf8"), /[\w-]+\.wasm\b/, key);
  }
});

/** The engine, and what is only shown beside a terminal. */
const BESIDE_TERMINALS =
  /^(?:\.\.\/\.\.\/packages\/terminal-engine|src\/features\/(?:workbench|files|peek))\//;

test("no lazy page without a terminal loads wasm", () => {
  const manifest = readManifest();
  const holdsWasm = new Set(
    Object.keys(manifest).filter((key) => {
      const { file, assets = [] } = manifest[key];
      return (
        [file, ...assets].some((name) => name.endsWith(".wasm")) ||
        /\.wasm\b/.test(readFileSync(resolve(dist, file), "utf8"))
      );
    }),
  );
  const loadsWasm = Object.keys(manifest).filter((key) => {
    if (!manifest[key].isDynamicEntry) return false;
    const graph = new Set([key]);
    for (const chunk of graph) for (const next of manifest[chunk].imports ?? []) graph.add(next);
    return [...graph].some((chunk) => holdsWasm.has(chunk));
  });
  // Without these two the check no longer sees wasm.
  for (const page of ["space-page", "terminal-page"])
    assert.ok(loadsWasm.includes(`src/features/workbench/${page}.tsx`), page);
  assert.deepEqual(
    loadsWasm.filter((key) => !BESIDE_TERMINALS.test(key)),
    [],
  );
});

test("the Desktop build has the app without the Web workbench that the browser build carries", () => {
  const desktop = resolve(cwd(), "apps/web/dist-desktop");
  assert.ok(existsSync(resolve(desktop, "index.html")), "run `turbo run build:desktop` first");
  assert.deepEqual(findWebWorkbench(desktop), []);
  assert.notDeepEqual(findWebWorkbench(dist), [], "the check no longer recognizes the workbench");
});

test("SPA 壳 index.html 没有内联脚本（CSP 只放行同源 script-src 'self'）", () => {
  const html = readFileSync(resolve(dist, "index.html"), "utf8");
  // Check only opening tags (case-insensitive): forms like `>` inside attribute values or single-quoted attributes either match src or fail here.
  const tags = [...html.matchAll(/<script\b[^>]*>/gi)].map(([tag]) => tag);
  assert.ok(tags.length > 0, "SPA 壳里没有脚本");
  for (const tag of tags) {
    const src = /\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    assert.ok(src, `内联脚本：${tag.slice(0, 80)}`);
    const path = src[1] ?? src[2] ?? src[3] ?? "";
    assert.match(path, /^\/(?!\/)/, `脚本不是同源路径：${tag.slice(0, 80)}`);
    assert.ok(existsSync(resolve(dist, path.slice(1))), `脚本文件不在产物里：${path}`);
    // Entry module must not be async: external shell script must finish running first, or hydration will mismatch the prerendered shell (React #418).
    if (/\stype\s*=\s*["']?module\b/i.test(tag))
      assert.doesNotMatch(tag, /\sasync\b/i, `入口模块带 async：${tag.slice(0, 80)}`);
  }
  for (const [tag, body] of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi))
    assert.equal(body.trim(), "", `外链脚本不该带内容：${tag.slice(0, 80)}`);
  assert.doesNotMatch(html, /<[a-z][^>]*\son[a-z]+\s*=/i, "SPA 壳里有内联事件属性");
});

test("壳改写后的检查拦下改写正则认不出的内联脚本和内联事件", () => {
  const ok = '<script src="/a.js"></script><script type="module" src="/b.js"></script>';
  assert.doesNotThrow(() => assertShellScriptsExternal(ok));
  for (const bad of [
    '<script data-x="a>b">alert(1)</script>',
    "<SCRIPT>alert(1)</SCRIPT>",
    "<script type='module'>import('/x.js')</script>",
    '<script src="/a.js">alert(1)</script>',
    '<img src="/x.png" onerror="alert(1)">',
    '<body ONLOAD="alert(1)">',
  ])
    assert.throws(() => assertShellScriptsExternal(bad), Error, bad);
});
