import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const [output, target, addonPath] = process.argv.slice(2);
if (!output || Boolean(target) !== Boolean(addonPath)) {
  throw new Error(
    "Usage: bun tooling/accept/build-sigo-bun-spike.mjs OUTPUT [TARGET WATCHER_NODE]",
  );
}
const entry = join(root, "apps/host-daemon/src/main.ts");
const daemon = join(root, "apps/host-daemon/src/daemon.ts");
const requireFiles = createRequire(join(root, "contexts/files/package.json"));
const requireWatcher = createRequire(requireFiles.resolve("@parcel/watcher"));
const wrapper = requireWatcher.resolve("./wrapper.js");
const nativePackage = `@parcel/watcher-${process.platform}-${process.arch}${process.platform === "linux" ? "-glibc" : ""}`;
const addon = addonPath ? resolve(addonPath) : requireWatcher.resolve(nativePackage);
const temp = await mkdtemp(join(tmpdir(), "sigo-bun-build-"));
try {
  const archive = join(temp, "workbench.tar.gz");
  const assets = join(root, "apps/web/dist");
  const tar = Bun.spawnSync(["tar", "-czf", archive, "-C", assets, "."]);
  if (tar.exitCode !== 0) throw new Error(tar.stderr.toString());

  await Bun.build({
    entrypoints: [entry],
    conditions: ["@sigo/source"],
    format: "esm",
    bytecode: true,
    compile: { outfile: resolve(output), ...(target && { target }) },
    plugins: [
      {
        name: "sigo-bun-spike",
        setup(build) {
          // The plain build cannot trace the watcher's platform-dependent require().
          build.onResolve({ filter: /^@parcel\/watcher$/ }, () => ({
            path: "watcher",
            namespace: "sigo-spike",
          }));
          build.onLoad({ filter: /^watcher$/, namespace: "sigo-spike" }, () => ({
            contents: `
              import { createWrapper } from ${JSON.stringify(wrapper)};
              import binding from ${JSON.stringify(addon)};
              export default createWrapper(binding);
            `,
            loader: "js",
          }));
          // WebAssets uses realpath for confinement. Stage real files from the embedded archive.
          build.onLoad({ filter: /daemon\.ts$/ }, async ({ path }) => {
            if (path !== daemon) return;
            const source = await readFile(path, "utf8");
            const defaultAssets = 'dirname(fileURLToPath(import.meta.resolve("@sigo/web/assets")))';
            const nodeStore =
              'import { openNodeSqliteStore, runNamespaceMigrations } from "@sigo/sqlite-store";';
            if (!source.includes(defaultAssets) || !source.includes(nodeStore)) {
              throw new Error("The daemon's Workbench asset or SQLite store wiring changed.");
            }
            return {
              contents:
                `
                  import { mkdtemp as spikeMkdtemp } from "node:fs/promises";
                  import { rmSync as spikeRemove } from "node:fs";
                  import { tmpdir as spikeTmpdir } from "node:os";
                  import spikeArchive from ${JSON.stringify(archive)} with { type: "file" };
                  async function unpackWorkbench() {
                    const directory = await spikeMkdtemp(join(spikeTmpdir(), "sigo-bun-assets-"));
                    process.once("exit", () => spikeRemove(directory, { recursive: true, force: true }));
                    await new Bun.Archive(Bun.file(spikeArchive)).extract(directory);
                    return directory;
                  }
                ` +
                source
                  .replace(defaultAssets, "(await unpackWorkbench())")
                  .replace(
                    nodeStore,
                    'import { runNamespaceMigrations } from "@sigo/sqlite-store";\n' +
                      'import { openBunSqliteStore as openNodeSqliteStore } from "@sigo/sqlite-store/bun";',
                  ),
              loader: "ts",
            };
          });
        },
      },
    ],
  });
} finally {
  await rm(temp, { recursive: true, force: true });
}
