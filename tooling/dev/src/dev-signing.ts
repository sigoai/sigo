import { spawnSync } from "node:child_process";

/**
 * Pick a code signing identity from `security find-identity -v -p codesigning` output. Returns the
 * certificate hash because names can repeat, and sorts so every launch picks the same certificate:
 * macOS ties Keychain access to it.
 */
export function selectDevSigningIdentity(output: string): string | undefined {
  return [...output.matchAll(/^\s*\d+\)\s+([0-9A-F]{40})\s+"Apple Development: /gm)]
    .flatMap((match) => match[1] ?? [])
    .toSorted()[0];
}

/** Identity for the dev Desktop host: `SIGO_DEV_SIGN_IDENTITY`, else an installed Apple Development certificate. */
export function resolveDevSigningIdentity(env: NodeJS.ProcessEnv): string | undefined {
  const configured = env["SIGO_DEV_SIGN_IDENTITY"]?.trim();
  if (configured) return configured;
  if (process.platform !== "darwin") return undefined;
  const result = spawnSync("security", ["find-identity", "-v", "-p", "codesigning"], {
    encoding: "utf8",
  });
  return result.status === 0 ? selectDevSigningIdentity(result.stdout) : undefined;
}
