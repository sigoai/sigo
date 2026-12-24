import type { ManagedStore } from "@sigo/state";
import type { TerminalReference } from "@sigo/terminals/contract";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import type { TerminalFiles } from "../files/terminal-files.ts";
import type { KeyPolicy, TerminalElements } from "./terminal-input.ts";
import type { TerminalSessionState } from "./terminal-session-state.ts";
import type { TerminalLook } from "./terminal-surface.ts";

export interface TerminalConnectionOptions {
  readonly client: Pick<EnvironmentClient, "channel">;
  readonly reference: TerminalReference;
  readonly elements: TerminalElements;
  readonly keys: KeyPolicy;
  readonly look: TerminalLook;
  readonly store: ManagedStore<TerminalSessionState>;
  readonly shown: boolean;
  readonly take: boolean;
  readonly files: () => TerminalFiles | undefined;
}
