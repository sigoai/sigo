import {
  CORE_UNAVAILABLE_DOMAIN_CODE,
  DaemonRpcError,
  StatusCode,
  TerminalDirectoryService,
  type DaemonRpcClient,
} from "@sigo/daemon-protocol";

import type { EnvironmentDirectory } from "../environment-stream-contract.ts";
import { decodeProtoEnvironmentDirectory } from "./proto-stream.ts";

/** Read the terminal directory once. `refresh` asks the core again instead of using the projection. */
export async function readEnvironmentDirectory(
  rpc: DaemonRpcClient,
  { refresh = false }: { refresh?: boolean } = {},
  signal?: AbortSignal,
): Promise<EnvironmentDirectory> {
  const { directory } = await rpc.unary(
    TerminalDirectoryService.method.listDirectory,
    { refresh },
    { deadlineMs: 20_000, ...(signal && { signal }) },
  );
  if (!directory)
    throw new DaemonRpcError(
      StatusCode.UNAVAILABLE,
      CORE_UNAVAILABLE_DOMAIN_CODE,
      "The Host daemon has no terminal directory.",
    );
  return decodeProtoEnvironmentDirectory(directory);
}
