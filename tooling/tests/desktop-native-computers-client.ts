import { z } from "zod";

import {
  paneMetricsSchema,
  type NativeDesktopClient,
  type PaneMetrics,
} from "./desktop-native-fixture.ts";

export const computerSpaceSchema = z.object({
  id: z.string(),
  name: z.string(),
  coreId: z.string(),
  checkoutDirectory: z.string(),
  firstTerminalId: z.string(),
});

export const computerInboxEntrySchema = z.object({
  environmentId: z.string(),
  computerName: z.string(),
  coreId: z.string(),
  terminalId: z.string(),
  title: z.string(),
  agent: z.string(),
  state: z.string(),
  group: z.string(),
  spaceName: z.string(),
});

export const computerEntrySchema = z.object({
  environmentId: z.string(),
  name: z.string(),
  isSelf: z.boolean(),
  status: z.string(),
  serviceOnline: z.boolean(),
  generation: z.string(),
  verificationCode: z.string(),
  pendingExpiresAtMs: z.number(),
  statusMessage: z.string(),
  canCreate: z.boolean(),
  canRemove: z.boolean(),
  spaces: z.array(computerSpaceSchema),
  terminalCount: z.number(),
});

export type ComputerEntry = z.infer<typeof computerEntrySchema>;

export const computersSnapshotSchema = z.object({
  signedIn: z.boolean(),
  quota: z.number(),
  filter: z.string(),
  activeEnvironmentId: z.string(),
  activeSpaceId: z.string(),
  activePaneId: z.string(),
  activeTerminalId: z.string(),
  opening: z.boolean(),
  openingEnvironmentId: z.string(),
  canGoBack: z.boolean(),
  canGoForward: z.boolean(),
  removeConfirmEnvironmentId: z.string(),
  removeConfirmName: z.string(),
  computers: z.array(computerEntrySchema),
  inbox: z.array(computerInboxEntrySchema),
  revision: z.number(),
});

export type ComputersSnapshot = z.infer<typeof computersSnapshotSchema>;

export const openComputerTerminalResultSchema = z.object({
  environmentId: z.string(),
  coreId: z.string(),
  terminalId: z.string(),
  paneId: z.string(),
  controlState: z.string(),
  outputBytes: z.number(),
  snapshot: computersSnapshotSchema,
});

export type OpenComputerTerminalResult = z.infer<typeof openComputerTerminalResultSchema>;

/** Typed automation RPC wrapper for `computers.*` methods exposed by `sigo-native` (`SIGO-1055`). */
export class ComputersAutomationClient {
  private readonly rpc: NativeDesktopClient;

  constructor(rpc: NativeDesktopClient) {
    this.rpc = rpc;
  }

  async snapshot(): Promise<ComputersSnapshot> {
    return computersSnapshotSchema.parse(await this.rpc.call("computers.snapshot"));
  }

  async refresh(): Promise<ComputersSnapshot> {
    return computersSnapshotSchema.parse(await this.rpc.call("computers.refresh"));
  }

  async linkLocalDaemon(): Promise<boolean> {
    const res = z
      .object({ linked: z.boolean() })
      .parse(await this.rpc.call("computers.linkLocalDaemon"));
    return res.linked;
  }

  async setFilter(filter: string): Promise<ComputersSnapshot> {
    return computersSnapshotSchema.parse(await this.rpc.call("computers.setFilter", { filter }));
  }

  async retry(environmentId: string): Promise<ComputersSnapshot> {
    return computersSnapshotSchema.parse(await this.rpc.call("computers.retry", { environmentId }));
  }

  async poll(environmentId: string): Promise<ComputersSnapshot> {
    return computersSnapshotSchema.parse(await this.rpc.call("computers.poll", { environmentId }));
  }

  async openTerminal(params: {
    environmentId: string;
    coreId?: string;
    spaceId?: string;
    terminalId?: string;
    paneId?: string;
    cols?: number;
    rows?: number;
    autoTake?: boolean;
    waitForFirstFrameMs?: number;
  }): Promise<OpenComputerTerminalResult> {
    return openComputerTerminalResultSchema.parse(
      await this.rpc.call("computers.openTerminal", params),
    );
  }

  async sendInput(environmentId: string, paneId: string, text: string): Promise<number> {
    const res = z
      .object({ bytes: z.number() })
      .parse(await this.rpc.call("computers.sendInput", { environmentId, paneId, text }));
    return res.bytes;
  }

  async sendKey(
    environmentId: string,
    paneId: string,
    code: string,
    text?: string,
    mods?: number,
  ): Promise<number> {
    const res = z.object({ bytes: z.number() }).parse(
      await this.rpc.call("computers.sendKey", {
        environmentId,
        paneId,
        code,
        ...(text !== undefined && { text }),
        ...(mods !== undefined && { mods }),
      }),
    );
    return res.bytes;
  }

  async pasteImage(
    environmentId: string,
    paneId: string,
    dataBase64: string,
    mimeType = "image/png",
    bracketed = true,
  ): Promise<string> {
    const res = z.object({ result: z.string() }).parse(
      await this.rpc.call("computers.pasteImage", {
        environmentId,
        paneId,
        mimeType,
        dataBase64,
        bracketed,
      }),
    );
    return res.result;
  }

  async paneGridText(environmentId: string, paneId: string) {
    return z
      .object({
        paneId: z.string(),
        cols: z.number(),
        rows: z.number(),
        lines: z.array(z.string()),
        text: z.string(),
      })
      .parse(await this.rpc.call("computers.paneGridText", { environmentId, paneId }));
  }

  async paneMetrics(environmentId: string, paneId: string): Promise<PaneMetrics> {
    return paneMetricsSchema.parse(
      await this.rpc.call("computers.paneMetrics", { environmentId, paneId }),
    );
  }

  async createTerminal(params: {
    environmentId: string;
    coreId?: string;
    spaceId?: string;
    spaceName?: string;
    folder?: string;
    worktree?: string;
    command?: string;
    name?: string;
  }) {
    return z
      .object({
        outcome: z.string(),
        coreId: z.string(),
        version: z.number().optional(),
        createdTabId: z.string().nullable().optional(),
        createdPaneId: z.string().nullable().optional(),
        focusedPaneId: z.string().nullable().optional(),
        currentVersion: z.number().optional(),
        code: z.string().optional(),
      })
      .parse(await this.rpc.call("computers.createTerminal", params));
  }

  async renameSpace(params: {
    environmentId: string;
    coreId?: string;
    spaceId: string;
    name: string;
  }): Promise<Record<string, unknown>> {
    return z
      .record(z.string(), z.unknown())
      .parse(await this.rpc.call("computers.renameSpace", params));
  }

  async requestRemove(environmentId: string): Promise<ComputersSnapshot> {
    return computersSnapshotSchema.parse(
      await this.rpc.call("computers.requestRemove", { environmentId }),
    );
  }

  async cancelRemove(): Promise<ComputersSnapshot> {
    return computersSnapshotSchema.parse(await this.rpc.call("computers.cancelRemove"));
  }

  async confirmRemove(environmentId?: string): Promise<ComputersSnapshot> {
    return computersSnapshotSchema.parse(
      await this.rpc.call(
        "computers.confirmRemove",
        environmentId !== undefined ? { environmentId } : {},
      ),
    );
  }

  async historyBack(): Promise<ComputersSnapshot> {
    return computersSnapshotSchema.parse(await this.rpc.call("computers.historyBack"));
  }

  async historyForward(): Promise<ComputersSnapshot> {
    return computersSnapshotSchema.parse(await this.rpc.call("computers.historyForward"));
  }
}
