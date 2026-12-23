import type { Accessor } from "../nsh/index.d.ts";

export interface ScratchSnapshot {
  readonly open: boolean;
  readonly phase: string;
  readonly paneId: string;
  readonly terminalId: string;
  readonly root: string;
  readonly name: string;
  readonly heading: string;
  readonly zoomed: boolean;
  readonly focusTarget: string;
  readonly pasteMenuEnabled: boolean;
  readonly searchCommandEnabled: boolean;
  readonly searchOpen: boolean;
  readonly observing: boolean;
  readonly pasteGeneration: number;
  readonly generation: number;
  readonly error: string;
  readonly recoveryAction: string;
  readonly rootSource: string;
  readonly spaceId: string;
  readonly foregroundBusy: boolean;
  readonly canOpen: boolean;
  readonly disabledReason: string;
  readonly needsSpace: boolean;
  readonly openAsPaneBusy: boolean;
  readonly heightRatio: number;
  readonly heightPx: number;
  readonly stageWidthPx: number;
  readonly stageHeightPx: number;
  readonly sheetWidthPx: number;
  readonly sheetHeightPx: number;
  readonly cols: number;
  readonly rows: number;
  readonly pendingInputBytes: number;
  readonly hasLiveSession: boolean;
  readonly revision: number;
}

export interface OpenAsPaneOutcome {
  readonly ok: boolean;
  readonly spaceId: string;
  readonly tabId: string;
  readonly paneId: string;
  readonly terminalId: string;
  readonly error: string;
  readonly recoveryAction: string;
}

export interface SigoScratchModule {
  snapshot(): Promise<Accessor<ScratchSnapshot>>;
  toggle(): Promise<ScratchSnapshot>;
  open(): Promise<ScratchSnapshot>;
  close(): ScratchSnapshot;
  toggleZoom(): Promise<ScratchSnapshot>;
  setZoomed(zoomed: boolean): ScratchSnapshot;
  setFocus(target: string): Promise<ScratchSnapshot>;
  setSearchOpen(open: boolean): Promise<ScratchSnapshot>;
  retry(): ScratchSnapshot;
  openForSpace(spaceId: string): ScratchSnapshot;
  cancelSpacePicker(): ScratchSnapshot;
  completeSpacePickerCancel(): ScratchSnapshot;
  dismissError(): ScratchSnapshot;
  openAsPane(): Promise<OpenAsPaneOutcome>;
  setStageGeometry(width: number, height: number): ScratchSnapshot;
  setSheetHeight(height: number): ScratchSnapshot;
  setSheetSize(width: number, height: number): ScratchSnapshot;
}
