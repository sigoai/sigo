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
  healthy:
    | boolean
    | "missing-storage"
    | "activation-fails"
    | "replica-missing-storage"
    | "relay-preparation-paused" = true,
): void {
  const runtime = join(home, ".sigo", "runtime");
  const release = join(runtime, "versions", version);
  mkdirSync(release, { recursive: true, mode: 0o700 });
  const binary = join(release, "sigo");
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  if (healthy === "relay-preparation-paused") {
    const paused = quote(join(home, "relay-preparation-paused"));
    const proceed = quote(join(home, "relay-preparation-proceed"));
    writeFileSync(
      binary,
      `#!/bin/sh
if [ "$2" = relay ] && mkdir ${paused} 2>/dev/null; then
  while [ ! -f ${proceed} ]; do sleep 0.05; done
fi
exec ${quote(compiledSigo())} "$@"
`,
    );
  } else if (typeof healthy === "string") {
    const fixture = fileURLToPath(new URL("./access-upgrade-fixture.ts", import.meta.url));
    const role = healthy === "replica-missing-storage" ? "replica" : "access";
    const failure = healthy === "replica-missing-storage" ? "missing-storage" : healthy;
    writeFileSync(
      binary,
      `#!/bin/sh
if [ "$2" = ${role} ]; then
  exec ${quote(process.execPath)} ${quote(fixture)} ${quote(failure)} ${quote(compiledSigo())} "$@"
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
