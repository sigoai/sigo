import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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
