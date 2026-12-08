// Seam A test fixture: mounts the view exclusively through the public API. Terminal state comes from a local presentation path screen model:
// VT text written by tests is parsed by same-thread wasm libghostty-vt and published to the screen SAB (../test-terminal); the view reads it,
// and drawing goes to a recording renderer stub whose received appearance and interaction overlays are asserted.
import { mountTerminalView } from "../index.ts";
import type {
  ExternalRendererLook,
  ExternalRendererOverlay,
  ExternalTerminalModel,
  ExternalTerminalRenderer,
  TerminalInput,
  TerminalLegacyEdit,
  TerminalView,
  TerminalViewOptions,
} from "../index.ts";
import type { TerminalViewHost } from "../index.ts";
import { VtTestTerminal } from "../test-terminal/index.ts";
import { loadVt } from "./vt.ts";

/** Bytes emitted by edit bindings in legacy mode (readline / zle defaults). */
const LEGACY_EDIT_BYTES: Record<TerminalLegacyEdit, string> = {
  "word-left": "\x1bb",
  "word-right": "\x1bf",
  "delete-word": "\x17",
  "line-start": "\x01",
  "line-end": "\x05",
  "delete-line": "\x15",
};

/** Test theme: background, foreground, and red are clearly distinct. */
export const TEST_THEME = {
  background: "#101010",
  foreground: "#f0f0f0",
  cursor: "#f0f0f0",
  red: "#ff0000",
} as const;

/** Renderer stub: records the container, appearance looks, and interaction overlays pushed by the view. */
export class RecordingRenderer implements ExternalTerminalRenderer {
  container: HTMLElement | undefined;
  looks: ExternalRendererLook[] = [];
  overlays: ExternalRendererOverlay[] = [];

  attach(container: HTMLElement): void {
    this.container = container;
  }

  configure(look: ExternalRendererLook): void {
    this.looks.push(look);
  }

  overlay(state: ExternalRendererOverlay): void {
    this.overlays.push(state);
  }

  /** Latest interaction overlay. */
  get layer(): ExternalRendererOverlay | undefined {
    return this.overlays.at(-1);
  }

  /** Latest appearance look. */
  get last(): ExternalRendererLook | undefined {
    return this.looks.at(-1);
  }
}

export interface Mounted {
  host: HTMLElement;
  view: TerminalView;
  renderer: RecordingRenderer;
  /**
   * Input event `kind` and `data` (strips time-varying `at` and semantic fields for literal comparison;
   * key release events carry no bytes and are excluded).
   */
  inputs: TerminalInput[];
  /** Verbatim recorded input events (including `at`, `key`, `mouse`). */
  rawInputs: TerminalInput[];
  /** Encode recorded semantic keys using the terminal's current mode (same libghostty-vt key encoder as Local workbench). */
  encodeKeys(): Promise<string[]>;
  /** Write VT output: parse, publish to screen SAB, and refresh (same as Local workbench receiving a new frame). Unavailable with external model. */
  write(text: string): Promise<void>;
  /** Write segments sequentially separated by `gapMs` (for timing-sensitive tests like throttling and announcements). */
  play(texts: readonly string[], gapMs: number): Promise<void>;
  /** Resize like PTY resize: terminal resizes grid and publishes full screen, then view resizes. */
  resize(cols: number, rows: number): Promise<void>;
  cleanup(): void;
}

export async function mountForTest(
  options: Partial<Omit<TerminalViewOptions, "model" | "renderer">> & {
    model?: ExternalTerminalModel;
    renderer?: RecordingRenderer;
    /** VT output written to the terminal before mounting the view (initial screen content at mount time). */
    initial?: string;
    /** Wire scrollback search (libghostty-vt search, matching Local workbench local presentation path). */
    withSearch?: boolean;
  } = {},
): Promise<Mounted> {
  const { model, renderer: given, initial = "", withSearch = false, ...rest } = options;
  const cols = rest.cols ?? 20;
  const rows = rest.rows ?? 5;
  const vt = await loadVt();
  const terminal = model ? undefined : new VtTestTerminal(vt.runtime, cols, rows);
  if (terminal && initial) terminal.write(initial);
  const host = document.createElement("div");
  document.body.append(host);
  const renderer = given ?? new RecordingRenderer();
  const searchHost: TerminalViewHost | undefined =
    withSearch && terminal
      ? {
          search: async (query, searchOptions) =>
            query ? terminal.search(query, searchOptions?.caseSensitive) : null,
        }
      : undefined;
  const view = mountTerminalView(host, {
    cols,
    rows,
    appearance: { fontFamily: "monospace", fontSize: 16, theme: TEST_THEME },
    ...rest,
    model: model ?? (terminal as VtTestTerminal).model,
    renderer,
    ...(searchHost && { host: searchHost }),
  });
  const inputs: TerminalInput[] = [];
  const rawInputs: TerminalInput[] = [];
  view.on("input", (input) => {
    rawInputs.push(input);
    if (input.key?.action !== "release") inputs.push({ kind: input.kind, data: input.data });
  });
  const own = () => {
    if (!terminal) throw new Error("Cannot write VT when using an external fake model");
    return terminal;
  };
  const decoder = new TextDecoder();
  return {
    host,
    view,
    renderer,
    inputs,
    rawInputs,
    async encodeKeys() {
      const modes = own().model.keyModes();
      // Matches Local workbench local presentation path: in legacy mode, press/repeat edit bindings emit their control bytes directly, and everything else goes through the key encoder.
      return rawInputs.flatMap(({ key }) => {
        if (!key) return [];
        if (key.legacyEdit && modes.kittyFlags === 0 && key.action !== "release")
          return [LEGACY_EDIT_BYTES[key.legacyEdit]];
        return [decoder.decode(vt.encoders.keys.encode(key, modes))];
      });
    },
    async write(text) {
      own().write(text);
      view.refresh();
    },
    async play(texts, gapMs) {
      const target = own();
      for (const [index, text] of texts.entries()) {
        if (index > 0) await new Promise((resolve) => setTimeout(resolve, gapMs));
        target.write(text);
        view.refresh();
      }
    },
    async resize(nextCols, nextRows) {
      own().resize(nextCols, nextRows);
      view.resize(nextCols, nextRows);
      view.refresh("snapshot");
    },
    cleanup() {
      view.dispose();
      host.remove();
      terminal?.free();
    },
  };
}

export function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
}
