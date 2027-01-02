/* tslint:disable */
/* eslint-disable */
/**
 * Who handles a pressed key: a shortcut (never typed text), the key encoder, or the input method,
 * which reports text.
 */

export type KeyRoute = "shortcut" | "key" | "text";
/**
 * Who holds control, as reported in a control record.
 */

export type LeaseOwner = "none" | "self" | "other";
/**
 * GPU API to draw with.
 */

export type RendererBackend = "webgpu" | "webgl2";
/**
 * How much a press selects.
 */

export type SelectionUnit = "character" | "word" | "line" | "rectangle";
/**
 * Outcome of a take, as reported in a control record.
 */

export type TakeOutcome = "none" | "taken" | "conflict" | "unavailable";
/**
 * What to send for produced text: nothing, the exact text once, or the pressed key.
 */

export type TextRoute = "nothing" | "commit" | "key";
/**
 * Why the Host daemon ended a mount: `service_lost` for the wire's `core_unavailable` reason,
 * `ended` for every other one.
 */

export type UnmountCause = "service_lost" | "ended";

/** A physical key as Ghostty's encoder names it, and its US code point. Both are 0 when unknown. */
export interface PhysicalKey {
    readonly key: number;
    readonly codepoint: number;
}



/** A record to send upstream. `epoch`, `seq` and `takeId` come only from the machine. */
export type TerminalAction =
| { readonly kind: "mount"; readonly cols: number; readonly rows: number; readonly visible: boolean }
| { readonly kind: "visibility"; readonly visible: boolean }
| { readonly kind: "take"; readonly takeId: number; readonly cols: number; readonly rows: number; readonly resume: boolean }
| { readonly kind: "resize"; readonly epoch: number; readonly seq: number; readonly cols: number; readonly rows: number }
| { readonly kind: "cell"; readonly width: number; readonly height: number }
| { readonly kind: "colors"; readonly foreground: number; readonly background: number; readonly cursor: number }
| { readonly kind: "input"; readonly epoch: number; readonly seq: number; readonly data: Uint8Array<ArrayBuffer> }
| { readonly kind: "reply"; readonly epoch: number; readonly seq: number; readonly data: Uint8Array<ArrayBuffer> }
/** Number for the image chunk that is ready; the page adds its bytes. */
| { readonly kind: "imageChunk"; readonly epoch: number; readonly seq: number }
| { readonly kind: "unmount" }
/** Not a record: tell the user that the input just given was not sent. */
| { readonly kind: "inputRefused" };

/** What the user can do with the pane now. `holder` is the other device in control, when known. */
export type ControlState =
| { readonly kind: "unmounted" }
| { readonly kind: "mounting" }
| { readonly kind: "observing"; readonly holder?: string }
| { readonly kind: "taking" }
| { readonly kind: "controlled"; readonly epoch: number };



/** In CSS pixels from the corner of the space that the tab has. */
export interface SplitRect {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}

export interface SplitDivider {
    readonly splitId: string;
    /** Counts the dividers of its split. */
    readonly dividerIndex: number;
    /** `row` has its panes side by side, so its dividers stand upright. */
    readonly axis: "row" | "column";
    readonly rect: SplitRect;
    /** The length that the children of its split share. */
    readonly containerExtent: number;
    /** The part of its two sides that is before it, from 0 to 1. */
    readonly share: number;
}

export interface SplitGeometry {
    readonly panes: readonly { readonly paneId: string; readonly rect: SplitRect }[];
    readonly dividers: readonly SplitDivider[];
}

/** New sizes for the children of one split, as the `resize-split` layout intent has them. */
export interface SplitSizes {
    readonly splitId: string;
    readonly sizes: { id: string; weight: number }[];
}

export type PaneDropZone = "left" | "right" | "top" | "bottom" | "center";

/** Beside a pane or, with `center`, in its place; or along a whole edge of the tab. */
export type PaneDropTarget =
| { readonly kind: "outer"; readonly zone: PaneDropZone }
| { readonly kind: "pane"; readonly paneId: string; readonly zone: PaneDropZone };

export interface PaneDrop {
    readonly target: PaneDropTarget;
    readonly highlightRect: SplitRect;
}



/** What a wheel event does: scroll the history here, nothing, or tell the program. */
export type WheelOutcome =
| { readonly kind: "scroll" }
| { readonly kind: "none" }
/** Report a press of each of these buttons, in order. */
| { readonly kind: "buttons"; readonly data: Uint8Array<ArrayBuffer> }
/** Send these cursor keys. */
| { readonly kind: "keys"; readonly data: Uint8Array<ArrayBuffer> };

/** A link on one row; both columns belong to it. */
export interface TerminalLink {
    readonly target: { readonly kind: "url"; readonly url: string } | TerminalFile;
    readonly startCol: number;
    readonly endCol: number;
}

/** A file that a program named. Only its computer knows whether it exists. */
export type TerminalFile = {
    /** Without the line that follows it. */
    readonly value: string;
    /** As the terminal shows it: a file may really be named `a:12`. */
    readonly rawValue: string;
    readonly line?: number;
} & (
| { readonly kind: "path" | "file-uri" }
/** From the folder that the shell reported when it printed the row. */
| { readonly kind: "relative"; readonly directoryUri: string }
);



/** What was just closed or opened again. `seq` changes whenever its text does. */
export interface CloseNotice {
    readonly seq: number;
    readonly variant: "offer" | "several" | "space" | "fallback" | "partial" | "failed" | "stuck";
    readonly text: string;
    readonly detail: string | null;
    readonly canUndo: boolean;
}

/** The body of the `restore-closed` layout intent. */
export interface RestoreClosed {
    readonly id: string;
    readonly closedSpace: unknown;
    readonly paneId?: string;
    readonly spaceIndex: number;
    readonly tabIndex: number;
    readonly sharedTerminals: string[];
}

/** The edits that move a pane, to apply in order, and where it is afterwards. */
export interface PaneMove {
    readonly tabId: string;
    readonly paneId: string;
    /** Layout intents. */
    readonly intents: readonly unknown[];
}



/**
 * A tab or a pane as it was before it closed.
 */
export class ClosedPlace {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    restore(): RestoreClosed;
    readonly terminalCount: number;
    /**
     * Terminals that no pane shows any more once it is closed.
     */
    readonly terminals: string[];
}

/**
 * One divider on its way, by the pointer or the arrow keys.
 */
export class DividerMove {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Moves it to `fraction` of the split's length away from where it started.
     */
    moveBy(fraction: number): void;
    /**
     * Undefined when another device removed the split.
     */
    static start(rootJson: string, splitId: string, dividerIndex: number): DividerMove | undefined;
    /**
     * Moves it one key press on, or back.
     */
    step(forward: boolean): void;
    /**
     * Undefined while it is where it started.
     */
    readonly sizes: SplitSizes | undefined;
}

/**
 * The Spaces of one core as this page shows them: which tab and pane are in front, and what was
 * closed. The layout itself belongs to the core; `apply` brings each version of it.
 */
export class LayoutScene {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Returns false, and changes nothing, for an older version than the one it has.
     */
    apply(version: number, valueJson?: string | null): boolean;
    /**
     * Remembers a tab, or one of its panes, before it closes. `titlesJson` has the shown title of
     * each terminal by its id; `restoreId` is a new UUID.
     */
    captureClose(restoreId: string, spaceId: string, tabId: string, paneId: string | null | undefined, titlesJson: string): ClosedPlace | undefined;
    closePeek(): void;
    /**
     * How many closes in a row made up the Space that `Undo` opens again, if it was a Space.
     */
    closedSpaceLength(): number | undefined;
    /**
     * The notice with this `seq` was shown for its full time. Nothing it offered can be undone
     * from it any more, so `startEnding` has its programs.
     */
    dismissNotice(seq: number): void;
    endingFailed(terminals: string[]): void;
    /**
     * Focuses a pane of the tab in front.
     */
    focusPane(paneId: string): boolean;
    focusedPane(tabId: string): string | undefined;
    frontTab(spaceId: string): string | undefined;
    /**
     * What `Undo` opens again next.
     */
    lastClosed(): ClosedPlace | undefined;
    constructor();
    /**
     * A terminal shows over the panes. Its program does not end with the pane that it had.
     */
    openPeek(terminalId: string): void;
    /**
     * The nearest pane on that side of the focused one, in the tab in front.
     */
    paneToward(direction: "left" | "right" | "up" | "down"): string | undefined;
    /**
     * The edits that move a pane into another tab of its Space, or into a new one without
     * `targetTabId`. Undefined when it cannot leave its tab. `id` is a new UUID.
     */
    planPaneMove(id: string, spaceId: string, tabId: string, paneId: string, targetTabId?: string | null): PaneMove | undefined;
    /**
     * The core answered the restore of `lastClosed()`; the next one can be restored.
     */
    popClosed(): void;
    /**
     * Keep the tabs of one Space together, even when they exceed the individual close limit.
     */
    recordClosedSpace(closed: ClosedPlace[], spaceName: string, agents: string[]): void;
    /**
     * The core closed it. `apply` its answer first: with its last tab the whole Space is closed.
     */
    recordClosed(closed: ClosedPlace, spaceId: string, spaceName: string): void;
    /**
     * Says how the restore of one tab or pane went. `exited` counts programs that had ended.
     */
    recordRestored(closed: ClosedPlace, restored: boolean, moved: boolean, exited: number): void;
    /**
     * Says how the restore of a whole Space went, in terminals.
     */
    recordSpaceRestored(open: number, ended: number): void;
    selectTab(spaceId: string, tabId: string): boolean;
    /**
     * Takes the terminals whose programs have to end now.
     */
    startEnding(): string[];
    readonly notice: CloseNotice | undefined;
}

/**
 * Who gets the mouse and the wheel in one terminal.
 */
export class PointerRules {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * The button to report to the program with this event, 0 for none, or `undefined` when the event
     * is for selecting text and links here. `action` is 0 for a press, 1 for a release, 2 for a move;
     * `button` is 1 left, 2 right, 3 middle, or 0.
     */
    mouse(action: number, button: number, mods: number): number | undefined;
    constructor();
    /**
     * Forgets the pressed button, for example when the pointer was taken away.
     */
    reset(): void;
    /**
     * Whether this page has control or is taking it. Without it the program gets no wheel.
     */
    setControlled(controlled: boolean): void;
    /**
     * What the program asked for, from the last screen's header.
     */
    setProgram(modes: number, altScreen: boolean, kittyFlags: number, cols: number, rows: number): void;
    /**
     * Routes one wheel event. `x` and `y` are positive to the right and down, like `WheelEvent`, in
     * notches of a mouse wheel or in pixels. `starts` is true for the first event of a gesture.
     */
    wheel(x: number, y: number, notches: boolean, starts: boolean, mods: number, cellWidth: number, cellHeight: number): WheelOutcome;
}

/**
 * The matches of one search and the active one. Matches come as four numbers each: start row and
 * column, then end row and column.
 */
export class SearchMatches {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * The matches of a new search. Returns the row to show, or `undefined`.
     */
    found(matches: Uint32Array, total: number): number | undefined;
    constructor();
    /**
     * Goes to the next match and returns its row, or `undefined`.
     */
    next(): number | undefined;
    /**
     * Goes to the match before and returns its row, or `undefined`.
     */
    previous(): number | undefined;
    /**
     * The matches of the same search after new output; the active match stays the active one.
     */
    refreshed(matches: Uint32Array, total: number): void;
    /**
     * Starts a search. Its matches come with `found`.
     */
    setQuery(query: string, caseSensitive: boolean): void;
    /**
     * The visible matches for `TerminalRenderer.setMatches`, four numbers each, after the position
     * of the active one among them (or 65535).
     */
    visible(top: number, rows: number, cols: number): Uint16Array;
    /**
     * The number of the active match, from 1; 0 when there is none.
     */
    readonly active: number;
    /**
     * How many matches there are, also the ones that were not loaded.
     */
    readonly total: number;
}

/**
 * Control, take IDs, epochs and input sequence numbers for one mounted terminal. Each method
 * reports one event and returns the records to send, in order.
 */
export class TerminalMachine {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * The Host daemon sent a control record. `cols` and `rows` are the PTY's grid when the record
     * states it (0 otherwise). `holder` names the other device for owner `other`.
     */
    control(epoch: number, takeId: number, take: TakeOutcome, cols: number, rows: number, owner: LeaseOwner, holder?: string | null): TerminalAction[];
    /**
     * The next chunk of an image upload is ready. Returns nothing without control.
     */
    imageChunkReady(): TerminalAction[];
    /**
     * The user typed or pasted. Takes control when Observing.
     */
    input(data: Uint8Array): TerminalAction[];
    /**
     * The user left the terminal.
     */
    leave(): TerminalAction[];
    /**
     * The pane was opened and measured: its grid, and the cell size in device pixels (0 when
     * unknown). With `autoTake` it takes control once mounted; without it the pane stays Observing.
     */
    mount(cols: number, rows: number, cellWidth: number, cellHeight: number, visible: boolean, autoTake: boolean): TerminalAction[];
    /**
     * The Host daemon confirmed the mount.
     */
    mounted(): TerminalAction[];
    constructor();
    /**
     * Encoded wheel, hover or drag reports. Never takes control.
     */
    pointerInput(data: Uint8Array): TerminalAction[];
    /**
     * The Host daemon sent a moved record: the PTY has a size this pane did not ask for. It never
     * resizes the PTY back by itself; the next typing or `take` does.
     */
    ptyMoved(seq: number, cols: number, rows: number): TerminalAction[];
    /**
     * A new records stream replaced the old one. Resumes control only if this pane held it.
     */
    remount(): TerminalAction[];
    /**
     * The local parser answered a program's query. Only a pane in control sends it.
     */
    reply(data: Uint8Array): TerminalAction[];
    /**
     * The pane was measured: its grid, and the cell size in device pixels (0 when unknown).
     */
    resized(cols: number, rows: number, cellWidth: number, cellHeight: number): TerminalAction[];
    /**
     * The colors programs see when they query them, as `0xRRGGBB`.
     */
    setColors(foreground: number, background: number, cursor: number): TerminalAction[];
    /**
     * The pane or its page was shown or hidden.
     */
    setVisible(visible: boolean): TerminalAction[];
    /**
     * The records stream ended.
     */
    streamReset(): TerminalAction[];
    /**
     * The user asked for control without typing.
     */
    take(): TerminalAction[];
    /**
     * The Host daemon ended the mount.
     */
    unmounted(cause: UnmountCause): TerminalAction[];
    readonly state: ControlState;
}

/**
 * Draws one terminal pane on one canvas. All sizes are device pixels.
 */
export class TerminalRenderer {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Applies a `ScreenUpdate` from the parser: the header, and the changed rows packed back to
     * back in `cells` and `extras`.
     */
    applyScreen(info: Uint32Array, rows: Uint16Array, cells: Uint32Array, extras: Uint32Array): void;
    /**
     * Underlines no link.
     */
    clearLink(): void;
    /**
     * Creates a renderer for a canvas whose `width` and `height` are already set. A canvas that
     * once gave out a WebGPU context never gives out a WebGL2 one, so choose the backend first
     * (`preferredBackend`). `fontSize` is in CSS pixels; `dpr` is the device pixel ratio. Call
     * `free()` when the pane closes, and hold the renderer until then: garbage collection frees it
     * too, and a freed renderer blanks its canvas.
     */
    static create(canvas: HTMLCanvasElement, backend: RendererBackend, fontFamily: string, fontSize: number, dpr: number): Promise<TerminalRenderer>;
    /**
     * Draws one frame now, without waiting for an animation frame. Returns `false` when the canvas
     * had no texture to draw to; draw again later. Throws on a GPU error, including one the
     * previous frame caused; create a new renderer on a new canvas then.
     */
    draw(): boolean;
    /**
     * Resizes the canvas, up to the largest side the GPU can draw. It is blank until the next
     * `draw()`, so draw in the same task.
     */
    resize(width: number, height: number): void;
    /**
     * Whether typing goes to this pane: the cursor is solid, and hollow otherwise.
     */
    setFocused(focused: boolean): void;
    /**
     * Pixels of one image (Kitty graphics protocol): RGBA with straight alpha. Send them before
     * the first `setPlacements` that shows this generation of the image.
     */
    setImage(id: number, generation: number, width: number, height: number, rgba: Uint8Array): void;
    /**
     * Underlines a link on one row; both columns belong to it.
     */
    setLink(row: number, startCol: number, endCol: number): void;
    /**
     * Shows search matches, as `SearchMatches.visible` gives them.
     */
    setMatches(matches: Uint16Array): void;
    /**
     * Shows the images at the parser's packed `placements`, and forgets the pixels of all others.
     * `offset` is how many rows the first drawn row is above the program's first screen row.
     */
    setPlacements(placements: Uint32Array, offset: number): void;
    /**
     * Shows the text an input method is composing at the cursor; empty text removes it. `start` and
     * `length` are its selected clause in UTF-16 units, or the caret when `length` is 0.
     */
    setPreedit(text: string, start: number, length: number): void;
    /**
     * Shows the selected cells, as `TerminalSelection.visible` gives them; none removes them.
     */
    setSelection(span: Uint16Array): void;
    /**
     * Sets the colors, as `0xRRGGBB`. `palette` holds the 16 ANSI colors.
     */
    setTheme(foreground: number, background: number, cursor: number, palette: Uint32Array): void;
    readonly cellHeight: number;
    readonly cellWidth: number;
}

/**
 * The selected text of one terminal.
 */
export class TerminalSelection {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Starts to select at a cell. A word or a line needs `selectAround` with its rows.
     */
    begin(row: number, col: number, rectangle: boolean): void;
    /**
     * Selects nothing. Returns whether something was selected.
     */
    clear(): boolean;
    /**
     * Extends the selection to a cell while the button is down.
     */
    extend(row: number, col: number): void;
    /**
     * Ends the drag. Returns `false`, and selects nothing, when it was only a click.
     */
    finish(): boolean;
    constructor();
    /**
     * The first and the last selected row, or `undefined`.
     */
    rows(): Uint32Array | undefined;
    /**
     * Selects the word or the line at a cell. The packed rows hold the whole line, from row `top`.
     */
    selectAround(unit: SelectionUnit, row: number, col: number, top: number, cols: number, cells: Uint32Array, extras: Uint32Array): void;
    /**
     * The selected text in these packed rows, which start at row `top`.
     */
    text(top: number, cols: number, cells: Uint32Array, extras: Uint32Array): string;
    /**
     * The visible part for `TerminalRenderer.setSelection`: start row and column, end row and
     * column, and 1 for a rectangle. Empty when nothing is visible.
     */
    visible(top: number, rows: number, cols: number): Uint16Array;
}

/**
 * Encodes pasted text, with the paste markers when the program asked for them.
 */
export function encodeTextPaste(text: string, bracketed: boolean): Uint8Array;

/**
 * The bytes of a line-editing shortcut (`word-left`, `delete-line`, ...), or `undefined` when the
 * program should get the encoded key.
 */
export function lineEditBytes(action: string, kittyFlags: number): Uint8Array | undefined;

/**
 * The web page or the file that is named at column `col` of one packed row.
 */
export function linkAt(col: number, cols: number, cells: Uint32Array, extras: Uint32Array): TerminalLink | undefined;

/**
 * Most matches a search loads; `total` counts all of them.
 */
export function maxLoadedMatches(): number;

/**
 * Where the pane `source` lands when it is let go at `(x, y)`, if anywhere. `previousJson` is the
 * target so far: near an edge it stays, so that the mark does not flicker.
 */
export function paneDrop(rootJson: string, width: number, height: number, source: string, x: number, y: number, previousJson?: string | null): PaneDrop | undefined;

/**
 * The key of a `KeyboardEvent.code`.
 */
export function physicalKey(code: string): PhysicalKey;

/**
 * Routes a key press. `mods` uses Ghostty's bits: Shift 1, Control 2, Alt 4, Command 8.
 */
export function routeKey(mods: number, composing: boolean): KeyRoute;

/**
 * Routes produced text. `composed` means it ends a composition; `fromKey` means the key press being
 * handled produced it.
 */
export function routeText(text: string, composed: boolean, fromKey: boolean): TextRoute;

/**
 * Where the panes and dividers of a tab are in `width` x `height`.
 */
export function solveSplits(rootJson: string, width: number, height: number): SplitGeometry;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
  readonly memory: WebAssembly.Memory;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
