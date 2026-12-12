import type { BotAgentDriver, BotTerminalRef } from "../contract.ts";

/** Input for spawning a Bot-managed coding terminal inside `herdr-core`. */
export interface SpawnBotRunInput {
  readonly botId: string;
  readonly taskId: string;
  readonly taskNumber: number;
  readonly runId: string;
  readonly title: string;
  readonly agentDriver: BotAgentDriver;
  readonly command?: string | undefined;
  readonly cwd?: string | undefined;
  readonly branch?: string | undefined;
}

/** Result returned by `BotRunPort.spawnRun` after starting a real `herdr-core` terminal. */
export interface SpawnBotRunResult {
  readonly coreId: string;
  readonly terminalAddress: string;
  readonly spaceId?: string | undefined;
  readonly worktreePath?: string | undefined;
  readonly branch?: string | undefined;
  readonly command: string;
}

/** Narrow port bridging `@sigo/bots` to `herdr-core` terminal execution (wired in `apps/host-daemon`). */
export interface BotRunPort {
  spawnRun(input: SpawnBotRunInput): Promise<SpawnBotRunResult>;
  sendRunInput(input: {
    readonly terminal: BotTerminalRef;
    readonly text: string;
    readonly pressEnter?: boolean | undefined;
  }): Promise<{ readonly sent: boolean; readonly reason?: string | undefined }>;
  stopRun(terminal: BotTerminalRef): Promise<void>;
  readRunTail(terminal: BotTerminalRef, lines?: number): Promise<readonly string[]>;
}
