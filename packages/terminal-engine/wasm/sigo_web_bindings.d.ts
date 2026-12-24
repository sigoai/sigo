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
| { readonly kind: "mount"; readonly visible: boolean }
| { readonly kind: "visibility"; readonly visible: boolean }
| { readonly kind: "take"; readonly takeId: number; readonly cols: number; readonly rows: number; readonly resume: boolean }
| { readonly kind: "resize"; readonly epoch: number; readonly cols: number; readonly rows: number }
| { readonly kind: "cell"; readonly width: number; readonly height: number }
| { readonly kind: "colors"; readonly foreground: number; readonly background: number; readonly cursor: number }
| { readonly kind: "input"; readonly epoch: number; readonly seq: number; readonly data: Uint8Array<ArrayBuffer> }
| { readonly kind: "reply"; readonly epoch: number; readonly seq: number; readonly data: Uint8Array<ArrayBuffer> }
| { readonly kind: "unmount" };

/** What the user can do with the pane now. `holder` is the other device in control, when known. */
export type ControlState =
| { readonly kind: "unmounted" }
| { readonly kind: "mounting" }
| { readonly kind: "observing"; readonly holder?: string }
| { readonly kind: "taking" }
| { readonly kind: "controlled"; readonly epoch: number };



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
     * The user typed or pasted. Takes control when Observing.
     */
    input(data: Uint8Array): TerminalAction[];
    /**
     * The user left the terminal.
     */
    leave(): TerminalAction[];
    /**
     * The user opened the pane. With `autoTake` it takes control once mounted and measured;
     * without it the pane stays Observing. Report the size with `resized`, before or after.
     */
    mount(visible: boolean, autoTake: boolean): TerminalAction[];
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
     * The Host daemon sent a size record: the PTY changed size. It never resizes the PTY back by
     * itself; the next typing or `take` does when another viewer moved it.
     */
    ptyResized(cols: number, rows: number): TerminalAction[];
    /**
     * A new records stream replaced the old one. Resumes control only if this pane held it.
     */
    remount(): TerminalAction[];
    /**
     * The local parser answered a program's query.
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
     * Shows the text an input method is composing at the cursor; empty text removes it. `start` and
     * `length` are its selected clause in UTF-16 units, or the caret when `length` is 0.
     */
    setPreedit(text: string, start: number, length: number): void;
    /**
     * Sets the colors, as `0xRRGGBB`. `palette` holds the 16 ANSI colors.
     */
    setTheme(foreground: number, background: number, cursor: number, palette: Uint32Array): void;
    readonly cellHeight: number;
    readonly cellWidth: number;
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
