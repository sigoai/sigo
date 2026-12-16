import { globSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { expect, test } from "vitest";

// ADR-0083: Desktop calls Host daemon with typed Protobuf RPCs. These guards keep the removed
// HTTP-to-Protobuf bridge, the extra renderer channels, and the loopback credential path out of Desktop;
// workbench-protocol.test.ts covers the 404.

const source = fileURLToPath(new URL("../src/", import.meta.url));
const files = globSync("**/*.{ts,cts}", { cwd: source });

test("has no HTTP-to-Protobuf bridge files", () => {
  expect(files).toContain("workbench-protocol.ts");
  expect(
    files.filter((file) =>
      /^(proto-.*-routes|proto-terminal-directory|proto-http-utils|holder-exit|process-log|record-port|records-handshake|terminal-records)\.ts$/.test(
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

test.each([
  ["the local credential file", /local-credential|LocalCredential|issueLocalOwnerToken/],
  ["the local session exchange", /\/api\/local\/session|OwnerSession|loopbackFetch/],
  ["handshake header injection", /recordsHandshakeHeaders|isStreamChannelPath/],
  [
    "the removed channels",
    /filesChannel|conversationsChannel|terminalRecords|(?:files|conversations)-channel-|terminal-records-(?:connect|link)/,
  ],
  ["the record port bridge", /bridgeRendererRecordsPort|serveRecordPort|RecordPort/],
  ["a probe over a temporary socket", /findServingHostDaemon|probeExisting|readHolder/],
  ["a WebSocket channel offer", /kind: "websocket"/],
  ["a wildcard loopback connect source", /ws:\/\/127\.0\.0\.1:\*(?!\/\*)/],
])("has no reference to %s", (_name, pattern) => {
  expect(files.filter((file) => pattern.test(readFileSync(source + file, "utf8")))).toEqual([]);
});
