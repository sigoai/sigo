import type { HostDaemonOptions } from "@sigo/host-daemon/daemon";
import type { StricliProcess } from "@stricli/core";

import type { AccountKeychain } from "./credential-store.ts";
import type { CliOutputWriter } from "./output.ts";

export interface CliRuntime {
  readonly accountKeychain?: AccountKeychain;
  readonly compiledExecutable?: string;
  readonly release?: {
    readonly version: string;
    readonly origin: string;
    readonly key?: string;
    readonly shim: string;
  };
  readonly chatCommand: readonly string[];
  readonly openBotStore?: NonNullable<HostDaemonOptions["openBotStore"]>;
  readonly stageWorkbench?: () => Promise<{ directory: string; dispose: () => Promise<void> }>;
}

export interface CliContext {
  readonly process: StricliProcess;
  readonly output: CliOutputWriter;
  readonly stateDirectory: string;
  readonly runtime: CliRuntime;
}
