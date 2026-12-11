import type { HostDaemonOptions } from "@sigo/host-daemon/daemon";
import type { StricliProcess } from "@stricli/core";

import type { AccountKeychain } from "./credential-store.ts";
import type { CliOutputWriter } from "./output.ts";

export interface CliRuntime {
  readonly accountKeychain?: AccountKeychain;
  readonly chatCommand: readonly string[];
  readonly openBotStore?: NonNullable<HostDaemonOptions["openBotStore"]>;
  readonly compiledExecutable?: string;
  readonly stageWorkbench?: () => Promise<{ directory: string; dispose: () => Promise<void> }>;
}

export interface CliContext {
  readonly process: StricliProcess;
  readonly output: CliOutputWriter;
  readonly stateDirectory: string;
  readonly runtime: CliRuntime;
}
