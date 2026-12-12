import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { compiledSigo } from "./host-daemon-fixture.ts";

/** Model the immutable runtime store directory published by the installer, under the test's HOME. */
export function stageWorkerRelease(
  home: string,
  version: string,
  healthy: boolean | "missing-storage" | "activation-fails" = true,
): void {
  const runtime = join(home, ".sigo", "runtime");
  const release = join(runtime, "versions", version);
  mkdirSync(release, { recursive: true, mode: 0o700 });
  const binary = join(release, "sigo");
  if (typeof healthy === "string") {
    const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
    const fixture = fileURLToPath(new URL("./access-upgrade-fixture.ts", import.meta.url));
    writeFileSync(
      binary,
      `#!/bin/sh
if [ "$2" = access ]; then
  exec ${quote(process.execPath)} ${quote(fixture)} ${quote(healthy)} ${quote(compiledSigo())} "$@"
fi
exec ${quote(compiledSigo())} "$@"
`,
    );
  } else if (healthy) copyFileSync(compiledSigo(), binary);
  else writeFileSync(binary, "#!/bin/sh\nexit 23\n");
  chmodSync(binary, 0o700);
  const pending = join(runtime, "next");
  symlinkSync(join("versions", version), pending);
  renameSync(pending, join(runtime, "current"));
}

export function activeWorkerPids(
  log: string,
  role: "Access" | "Runtime" | "Streams" | "Relay" | "Replica",
): number[] {
  const lines = log.matchAll(
    /(Access|Runtime|Streams|Relay|Replica) worker active \(pid (\d+)\)\./g,
  );
  return Array.from(lines).flatMap((match) => (match[1] === role ? [Number(match[2])] : []));
}
