import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { runtimeKeySchema, runtimeVersionSchema } from "../src/runtime-manifest.ts";

const bunVersion = "1.4.5";
if (Bun.version !== bunVersion)
  throw new Error(`Install Bun ${bunVersion} to compile the Sigo CLI.`);

const [output, target, addonPath, ...extra] = process.argv.slice(2);
if (
  extra.length ||
  Boolean(target) !== Boolean(addonPath) ||
  (target && !/^bun-(darwin|linux)-(arm64|x64)$/.test(target))
) {
  throw new Error("Usage: pnpm --filter @sigo/cli build:binary [OUTPUT [TARGET WATCHER_NODE]]");
}

const defaultOutput = fileURLToPath(new URL("../dist-bin/sigo", import.meta.url));
const outfile = output ? resolve(output) : defaultOutput;
const requireApp = createRequire(import.meta.url);
const requireWatcher = createRequire(requireApp.resolve("@parcel/watcher"));
const wrapper = requireWatcher.resolve("./wrapper.js");
const nativePackage = `@parcel/watcher-${process.platform}-${process.arch}${process.platform === "linux" ? "-glibc" : ""}`;
const addon = addonPath ? resolve(addonPath) : requireWatcher.resolve(nativePackage);
const assets = dirname(requireApp.resolve("@sigo/web/assets"));
const shim = fileURLToPath(new URL("../shim/sigo", import.meta.url));
const version = runtimeVersionSchema.parse(process.env.SIGO_RUNTIME_RELEASE_VERSION || "0.0.0");
const key = process.env.SIGO_RUNTIME_PUBLIC_KEY
  ? runtimeKeySchema.parse(process.env.SIGO_RUNTIME_PUBLIC_KEY)
  : undefined;
const origin = new URL(process.env.SIGO_RUNTIME_UPDATE_ORIGIN || "https://updates.sigo.sh");
if (
  origin.origin !== "https://updates.sigo.sh" &&
  (origin.protocol !== "http:" || origin.hostname !== "127.0.0.1")
)
  throw new Error("Use the pinned Sigo release feed or an isolated loopback build feed.");
const release = { version, origin: origin.origin, ...(key && { key }) };
const temporaryDirectory = await mkdtemp(join(tmpdir(), "sigo-compile-"));

try {
  const archive = join(temporaryDirectory, "workbench.tar.gz");
  const tar = Bun.spawnSync(["tar", "-czf", archive, "-C", assets, "."]);
  if (tar.exitCode !== 0)
    throw new Error(`Build the local workbench before compiling Sigo. ${tar.stderr.toString()}`);
  await mkdir(dirname(outfile), { recursive: true });
  const result = await Bun.build({
    entrypoints: [fileURLToPath(new URL("./entry.mjs", import.meta.url))],
    conditions: ["@sigo/source"],
    format: "esm",
    bytecode: true,
    compile: { outfile, ...(target && { target }) },
    plugins: [
      {
        name: "sigo-embedded-assets",
        setup(build) {
          build.onResolve({ filter: /^sigo:workbench$/ }, () => ({ path: archive }));
          build.onResolve({ filter: /^sigo:shim$/ }, () => ({
            path: "shim",
            namespace: "sigo-embed",
          }));
          build.onLoad({ filter: /^shim$/, namespace: "sigo-embed" }, async () => ({
            contents: await readFile(shim, "utf8"),
            loader: "text",
          }));
          build.onResolve({ filter: /^sigo:release$/ }, () => ({
            path: "release",
            namespace: "sigo-embed",
          }));
          build.onLoad({ filter: /^release$/, namespace: "sigo-embed" }, () => ({
            contents: JSON.stringify(release),
            loader: "json",
          }));
          // Parcel selects its optional native dependency with a dynamic require. Supply it explicitly.
          build.onResolve({ filter: /^@parcel\/watcher$/ }, () => ({
            path: "watcher",
            namespace: "sigo-embed",
          }));
          build.onLoad({ filter: /^watcher$/, namespace: "sigo-embed" }, () => ({
            contents: `
            import { createWrapper } from ${JSON.stringify(wrapper)};
            import binding from ${JSON.stringify(addon)};
            export default createWrapper(binding);
          `,
            loader: "js",
          }));
        },
      },
    ],
  });
  if (!result.success) throw new Error("Could not compile Sigo.", { cause: result.logs });
  console.log(outfile);
} finally {
  await rm(temporaryDirectory, { recursive: true, force: true });
}
