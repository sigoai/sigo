import { createHash } from "node:crypto";
import { cp, readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { build } from "vite";

import { gatheredSvg } from "./sky.ts";

/** Renames a file after its content. A browser keeps it (`public/_headers`), and it must match its page. */
async function nameByContent(dir: string, name: string) {
  const hash = createHash("sha256")
    .update(await readFile(join(dir, name)))
    .digest("hex");
  const hashed = name.replace(".", `-${hash.slice(0, 10)}.`);
  await rename(join(dir, name), join(dir, hashed));
  return `/home/${hashed}`;
}

export async function buildHome(out: string, shell: string) {
  const head = /<head>([\s\S]*?)<\/head>/.exec(shell)?.[1];
  const body = /<body>([\s\S]*?)<\/body>/.exec(shell)?.[1];
  if (!head || !body)
    throw new Error("Check the prerendered SPA shell before publishing the home page.");
  const dir = join(out, "home");
  await build({
    configFile: false,
    publicDir: false,
    build: {
      outDir: dir,
      lib: { entry: resolve("home/entry.ts"), formats: ["es"], fileName: () => "entry.js" },
    },
  });
  await cp("home/images", dir, { recursive: true });
  await writeFile(join(dir, "sky.svg"), gatheredSvg(720, 800));
  const fonts = [
    "inter-latin-wght-normal.woff2",
    "jetbrains-mono-latin-wght-normal.woff2",
    "Inter-OFL.txt",
    "JetBrainsMono-OFL.txt",
  ];
  for (const font of fonts) await cp(join("../../tooling/design/fonts", font), join(dir, font));
  const tokens = await readFile("../../docs/design/sigo-desk.css", "utf8");
  const styles = await readFile("home/home.css", "utf8");
  await writeFile(
    join(dir, "home.css"),
    tokens
      .replace(".sd-dark {", ".wh, .sd-dark {")
      .replace(".sd-light {", "@media(prefers-color-scheme:light){.wh {") +
      "}\n" +
      styles,
  );
  const home = await readFile("home/home.html", "utf8");
  const [dark, light] = [...tokens.matchAll(/--surface-ground: (#[0-9A-F]{6});/gi)].map(
    (match) => match[1],
  );
  if (!dark || !light) throw new Error("Check --surface-ground in docs/design/sigo-desk.css.");
  // The page has its color before any stylesheet arrives, and keeps it while the workbench takes over.
  const ground = `<style id="ground">html{background:${light}}html.dark{background:${dark}}</style>`;
  const script = await nameByContent(dir, "entry.js");
  const sheet = await nameByContent(dir, "home.css");
  return home
    .replace("/home/entry.js", script)
    .replace("/home/home.css", sheet)
    .replace("<!-- ground -->", ground)
    .replace(
      "<!-- workbench -->",
      () => `<template id="app-head">${head}</template><template id="app-body">${body}</template>`,
    );
}
