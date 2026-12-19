// Typed automation RPC helpers for SIGO-1068 native terminal interactions (NT-01..NT-11, DP-080..103).
import { z } from "zod";

import type { NativeDesktopClient } from "./desktop-native-fixture.ts";

export class NativeTerminalInteractions {
  private readonly client: NativeDesktopClient;

  constructor(client: NativeDesktopClient) {
    this.client = client;
  }

  async scroll(params: Record<string, unknown>) {
    return z
      .object({
        outcome: z.record(z.string(), z.unknown()),
        totalRows: z.number(),
        viewportOffset: z.number(),
        visibleRows: z.number(),
        rowsFromBottom: z.number(),
        subRowPx: z.number(),
        atBottom: z.boolean(),
        followBottom: z.boolean(),
      })
      .parse(await this.client.call("pane.scroll", params));
  }

  async select(params: Record<string, unknown>) {
    return z
      .object({
        hasSelection: z.boolean().optional(),
        cleared: z.boolean().optional(),
        text: z.string(),
      })
      .parse(await this.client.call("pane.select", params));
  }

  async copy(paneId: string) {
    return z
      .object({ copied: z.boolean(), text: z.string() })
      .parse(await this.client.call("pane.copy", { paneId }));
  }

  async paste(paneId: string) {
    return z
      .object({
        kind: z.string(),
        bytesSent: z.number(),
        pasteId: z.number().nullable(),
        alert: z.string().nullable(),
      })
      .parse(await this.client.call("pane.paste", { paneId }));
  }

  async ctrlV(paneId: string, opts: { composing?: boolean; sendRelease?: boolean } = {}) {
    return z
      .record(z.string(), z.unknown())
      .parse(await this.client.call("pane.ctrlV", { paneId, ...opts }));
  }

  async search(params: Record<string, unknown>) {
    return z
      .object({
        open: z.boolean(),
        query: z.string(),
        caseSensitive: z.boolean(),
        totalMatches: z.number(),
        loadedMatches: z.number(),
        activeIndex: z.number(),
        truncated: z.boolean(),
      })
      .parse(await this.client.call("pane.search", params));
  }

  async hoverLink(paneId: string, col: number, row: number) {
    return z
      .object({ link: z.record(z.string(), z.unknown()).nullable() })
      .parse(await this.client.call("pane.hoverLink", { paneId, col, row }));
  }

  async clickLink(paneId: string, col: number, row: number) {
    return z
      .object({
        activated: z.boolean(),
        link: z.record(z.string(), z.unknown()).optional(),
        outcome: z.record(z.string(), z.unknown()).optional(),
      })
      .parse(await this.client.call("pane.clickLink", { paneId, col, row }));
  }

  async filePeek(action: "get" | "close" | "openExternally" = "get") {
    return z
      .record(z.string(), z.unknown())
      .parse(await this.client.call("pane.filePeek", { action }));
  }

  async mouseEvent(params: Record<string, unknown>) {
    return z
      .object({
        outcome: z.string(),
        bytesHex: z.string().optional(),
        text: z.string().optional(),
      })
      .parse(await this.client.call("pane.mouseEvent", params));
  }

  async dropFiles(paneId: string, paths: readonly string[]) {
    return z
      .object({
        mode: z.string(),
        insertedText: z.string(),
        uploadIds: z.array(z.number()),
      })
      .parse(await this.client.call("pane.dropFiles", { paneId, paths }));
  }

  async uploadReceipts(paneId: string) {
    return z
      .object({ receipts: z.array(z.record(z.string(), z.unknown())) })
      .parse(await this.client.call("pane.uploadReceipts", { paneId }));
  }

  async font(params: Record<string, unknown> = { action: "get" }) {
    return z
      .object({ family: z.string(), sizePx: z.number() })
      .parse(await this.client.call("pane.font", params));
  }

  async optionAsAlt(mode?: string) {
    return z
      .object({ mode: z.string() })
      .parse(await this.client.call("pane.optionAsAlt", mode !== undefined ? { mode } : {}));
  }

  async redraw(paneId: string) {
    return z
      .object({ triggered: z.boolean() })
      .parse(await this.client.call("pane.redraw", { paneId }));
  }

  async keyboardAccess(params: Record<string, unknown>) {
    return z
      .object({ mode: z.string() })
      .parse(await this.client.call("pane.keyboardAccess", params));
  }

  async setRemoteMachine(paneId: string, isRemote: boolean) {
    return z
      .object({ isRemote: z.boolean() })
      .parse(await this.client.call("pane.setRemoteMachine", { paneId, isRemote }));
  }

  async secureInput(params: Record<string, unknown> = { action: "get" }) {
    return z
      .object({
        manualEnabled: z.boolean(),
        passwordPromptActive: z.boolean(),
        osActive: z.boolean(),
        osReportedEnabled: z.boolean().optional(),
        enableCount: z.number(),
        disableCount: z.number(),
      })
      .parse(await this.client.call("pane.secureInput", params));
  }

  async accessibility(paneId: string) {
    return z
      .object({
        paneId: z.string(),
        label: z.string(),
        roleDescription: z.string(),
        visibleLines: z.array(z.string()),
        value: z.string(),
        cursorCol: z.number(),
        cursorRow: z.number(),
        selectedText: z.string(),
        selectedRangeUtf16: z.tuple([z.number(), z.number()]),
        keyboardAccess: z.string(),
        passwordInput: z.boolean(),
      })
      .parse(await this.client.call("pane.accessibility", { paneId }));
  }

  async kittyState(paneId: string) {
    return z
      .object({
        placementCount: z.number(),
        placements: z.array(z.record(z.string(), z.unknown())),
        scrollOffset: z.number(),
        altScreen: z.boolean(),
      })
      .parse(await this.client.call("pane.kittyState", { paneId }));
  }

  async clipboardSet(params: Record<string, unknown>) {
    await this.client.call("test.clipboard.set", params);
  }

  async clipboardGet() {
    return z
      .object({
        current: z.record(z.string(), z.unknown()),
        lastCopied: z.string(),
        lastAlert: z.string().nullable(),
      })
      .parse(await this.client.call("test.clipboard.get"));
  }
}
