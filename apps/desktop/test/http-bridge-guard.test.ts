import { globSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { expect, test } from "vitest";

// ADR-0083: Desktop calls Host daemon with typed Protobuf RPCs. These guards keep the removed
// HTTP-to-Protobuf bridge out of the main process; workbench-protocol.test.ts covers the 404.

const source = fileURLToPath(new URL("../src/", import.meta.url));
const files = globSync("**/*.{ts,cts}", { cwd: source });

test("has no HTTP-to-Protobuf bridge files", () => {
  expect(files).toContain("workbench-protocol.ts");
  expect(
    files.filter((file) =>
      /^(proto-.*-routes|proto-terminal-directory|proto-http-utils|holder-exit|process-log)\.ts$/.test(
        file,
      ),
    ),
  ).toEqual([]);
});

test("has no HTTP-shaped Host daemon calls", () => {
  const bridge =
    /serveWorkbenchApi|dispatchProto\w*Route|callProto\w*Route|hostRequest|HostDaemonRequest|\.fetch\(\{/;
  expect(files.filter((file) => bridge.test(readFileSync(source + file, "utf8")))).toEqual([]);
});
