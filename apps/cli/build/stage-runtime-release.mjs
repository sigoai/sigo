import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  runtimeKeySchema,
  runtimeManifestSchema,
  runtimeVersionSchema,
  verifyRuntimeManifest,
} from "../src/runtime-manifest.ts";

const platforms = ["darwin", "linux"];
const architectures = ["arm64", "x64"];
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

const [versionArg, binaries, stage] = process.argv.slice(2);
if (!binaries || !stage) throw new Error("Usage: stage-runtime-release.mjs VERSION BINARIES STAGE");
const version = runtimeVersionSchema.parse(versionArg);
const keySeed = process.env.SIGO_RUNTIME_SIGNING_KEY;
if (!keySeed) throw new Error("SIGO_RUNTIME_SIGNING_KEY is required.");
const privateKey = createPrivateKey({
  key: Buffer.from(keySeed, "base64"),
  format: "der",
  type: "pkcs8",
});
const key = runtimeKeySchema.parse(process.env.SIGO_RUNTIME_PUBLIC_KEY);
if (
  privateKey.asymmetricKeyType !== "ed25519" ||
  createPublicKey(privateKey).export({ format: "jwk" }).x !== key
)
  throw new Error("The release signer does not match the compiled public key.");

const cli = join(stage, "cli");
const release = join(cli, "releases", version);
await mkdir(release, { recursive: true });
let bootstrap = await readFile(new URL("../distribution/bootstrap.sh", import.meta.url), "utf8");
bootstrap = bootstrap.replaceAll("@@VERSION@@", version);
const artifacts = [];
for (const platform of platforms) {
  for (const arch of architectures) {
    const target = `${platform}-${arch}`;
    const filename = `sigo-${target}`;
    const source = join(binaries, filename);
    const bytes = await readFile(source);
    const sha256 = hash(bytes);
    artifacts.push({ platform, arch, bytes: bytes.length, sha256 });
    bootstrap = bootstrap.replace(`@@${target.replace("-", "_").toUpperCase()}@@`, sha256);
    await copyFile(source, join(release, filename));
  }
}
const payload = Buffer.from(JSON.stringify(runtimeManifestSchema.parse({ version, artifacts })));
const envelope = {
  payload: payload.toString("base64url"),
  signature: sign(null, payload, privateKey).toString("base64url"),
};
verifyRuntimeManifest(envelope, key);
const signed = JSON.stringify(envelope) + "\n";
await writeFile(join(release, "manifest.json"), signed);
await writeFile(join(cli, "latest.json"), signed);

const shim = await readFile(new URL("../shim/sigo", import.meta.url), "utf8");
const homebrew = `${bootstrap}
if [ ! -L "\${HOME:-}/.sigo/runtime/current" ]; then
  bootstrap_sigo >&2
fi
${shim.replace(/^#![^\n]*\n/, "")}`;
const formula = await readFile(new URL("../distribution/sigo.rb", import.meta.url), "utf8");
await writeFile(join(release, "sigo"), homebrew, { mode: 0o755 });
await writeFile(
  join(release, "sigo.rb"),
  formula.replaceAll("@@VERSION@@", version).replace("@@SHIM_SHA256@@", hash(homebrew)),
);
await writeFile(join(cli, "install.sh"), `${bootstrap}\nbootstrap_sigo --install-command "$@"\n`, {
  mode: 0o755,
});
