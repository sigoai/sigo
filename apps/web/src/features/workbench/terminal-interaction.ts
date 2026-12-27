import type {
  Bindings,
  TerminalFile,
  TerminalMachine,
  TerminalRenderer,
} from "@sigo/terminal-engine/bindings";
import { INFO } from "@sigo/terminal-engine/layout";

import type { TerminalFiles } from "../files/terminal-files.ts";
import { copyText, writeProgramCopy } from "./terminal-copy.ts";
import { TerminalPointer, type OpenableLink } from "./terminal-pointer.ts";
import type {
  TerminalScreen,
  TerminalWorkerCommand,
  TerminalWorkerEvent,
} from "./terminal-port.ts";
import { TerminalReads } from "./terminal-reads.ts";
import { createTerminalSearch, type TerminalSearch } from "./terminal-search.ts";
import { TerminalSelection, type PackedLines, type TerminalCell } from "./terminal-selection.ts";
import type { TerminalSurface, VisibleLines } from "./terminal-surface.ts";

interface InteractionOptions {
  readonly host: HTMLElement;
  readonly bindings: Bindings;
  readonly mac: boolean;
  readonly surface: Pick<
    TerminalSurface,
    "cellSize" | "deviceCell" | "place" | "showLine" | "holdPosition" | "redraw"
  >;
  readonly machine: Pick<TerminalMachine, "state">;
  /** The keyboard is in this terminal. */
  readonly focused: () => boolean;
  readonly command: (command: TerminalWorkerCommand) => void;
  /** Bytes that take control, like typing. */
  readonly type: (bytes: Uint8Array) => void;
  /** Bytes that only follow the control this page has. */
  readonly point: (bytes: Uint8Array) => void;
  /** Undefined where nothing can show a file. */
  readonly files: () => TerminalFiles | undefined;
}

type InteractionEvent = Extract<
  TerminalWorkerEvent,
  { kind: "mouse" | "lines" | "matches" | "copied" }
>;
type HoveredLink = OpenableLink & { readonly line: number };

/** The mouse, the selection, links and search of one terminal, and what they draw on its screen. */
export class TerminalInteraction {
  readonly search: TerminalSearch;
  readonly #options: InteractionOptions;
  readonly #reads: TerminalReads;
  readonly #rules: InstanceType<Bindings["PointerRules"]>;
  readonly #matches: InstanceType<Bindings["SearchMatches"]>;
  readonly #selection: TerminalSelection;
  readonly #pointer: TerminalPointer;
  #link: HoveredLink | undefined;
  /** The line under the pointer. Every cell of it asks for its link. */
  #line: { readonly at: number; readonly lines: Promise<PackedLines> } | undefined;
  /** What the computer said about the files named on that line. */
  readonly #known = new Map<string, Promise<boolean>>();
  readonly #abort = new AbortController();
  #screen: Pick<TerminalScreen, "numbering" | "output"> | undefined;

  constructor(options: InteractionOptions) {
    this.#options = options;
    const { host, bindings, mac, surface, machine, command, point } = options;
    this.#reads = new TerminalReads(command, bindings.maxLoadedMatches());
    const rules = new bindings.PointerRules();
    this.#rules = rules;
    const matches = new bindings.SearchMatches();
    this.#matches = matches;
    this.search = createTerminalSearch({
      matches,
      run: this.#reads.search,
      show: surface.showLine,
      changed: () => {
        // The active match must not move away with the output while the user reads it.
        if (matches.active === 0) surface.holdPosition(false);
        surface.redraw();
      },
    });
    this.#selection = new TerminalSelection({
      rules: new bindings.TerminalSelection(),
      source: this.#reads,
      changed: surface.redraw,
    });
    this.#pointer = new TerminalPointer({
      host,
      mac,
      rules: {
        mouse: (action, button, mods) => rules.mouse(action, button, mods),
        reset: () => rules.reset(),
        wheel: (...event) => {
          const { kind } = machine.state;
          rules.setControlled(kind === "controlled" || kind === "taking");
          return rules.wheel(...event);
        },
      },
      place: surface.place,
      cell: surface.cellSize,
      selection: this.#selection,
      link: this.#linkAt,
      hovered: (link) => this.#hovered(link),
      report: (report, press) => command({ kind: "mouse", report, press, ...surface.deviceCell() }),
      send: point,
    });
  }

  dispose(): void {
    this.#abort.abort();
    this.#pointer.dispose();
    this.search.dispose();
    this.#selection.dispose();
    this.#rules.free();
    this.#matches.free();
  }

  /** A new screen comes; call this before it is drawn. */
  screen({ update: { info }, numbering, output }: TerminalScreen): void {
    const last = this.#screen;
    this.#screen = { numbering, output };
    this.#rules.setProgram(
      info[INFO.modes] ?? 0,
      info[INFO.altScreen] === 1,
      info[INFO.kitty] ?? 0,
      info[INFO.cols] ?? 0,
      info[INFO.rows] ?? 0,
    );
    if (last?.output !== output) this.#line = undefined;
    if (last && last.numbering !== numbering) {
      // Every line has a new number, so nothing that was marked can be found again.
      this.#line = undefined;
      this.#link = undefined;
      this.#selection.clear();
      const { open, query } = this.search.store.getState();
      if (open && query !== "") this.search.retry();
    } else if (last && last.output !== output) this.search.outputChanged();
  }

  /** Draws the visible part of the selection, the matches and the link. */
  readonly mark = (renderer: TerminalRenderer, { top, rows, cols }: VisibleLines): void => {
    renderer.setSelection(this.#selection.visible(top, rows, cols));
    renderer.setMatches(this.#matches.visible(top, rows, cols));
    const link = this.#link;
    const row = link ? link.line - top : -1;
    if (link && row >= 0 && row < rows) renderer.setLink(row, link.startCol, link.endCol);
    else renderer.clearLink();
  };

  receive(event: InteractionEvent): void {
    const { type, point, focused } = this.#options;
    if (event.kind === "mouse") (event.press ? type : point)(event.bytes);
    else if (event.kind !== "copied") this.#reads.answered(event);
    // A terminal that nobody looks at must not replace the clipboard.
    else if (focused()) writeProgramCopy(event.text);
  }

  /** The user typed, which ends the selection as on Desktop. */
  typed(): void {
    this.#selection.clear();
  }

  copy(): void {
    const text = this.#selection.text();
    if (text) copyText(text);
  }

  readonly #linkAt = async ({ line, col }: TerminalCell): Promise<OpenableLink | undefined> => {
    if (this.#line?.at !== line) {
      this.#line = { at: line, lines: this.#reads.lines(line, line) };
      this.#known.clear();
    }
    const { cols, cells, extras } = await this.#line.lines;
    const link = this.#options.bindings.linkAt(col, cols, cells, extras);
    if (!link) return undefined;
    const { target, startCol, endCol } = link;
    if (target.kind === "url") {
      const open = () => void window.open(target.url, "_blank", "noopener,noreferrer");
      return { startCol, endCol, open };
    }
    const files = this.#options.files();
    if (!files || !(await this.#exists(files, target))) return undefined;
    // A connection that ends meanwhile says so in the pane.
    const open = () => void files.open(target).catch(() => undefined);
    return { startCol, endCol, open };
  };

  /** Every word with a dot or a slash looks like a file, so only what the computer has is a link. */
  #exists(files: TerminalFiles, file: TerminalFile): Promise<boolean> {
    const key = JSON.stringify(file);
    const known = this.#known.get(key);
    if (known) return known;
    const asked = files.exists(file, this.#abort.signal);
    this.#known.set(key, asked);
    asked.catch(() => this.#known.delete(key));
    return asked;
  }

  #hovered(link: HoveredLink | undefined): void {
    this.#link = link;
    this.#options.host.style.cursor = link ? "pointer" : "";
    this.#options.surface.redraw();
  }
}
