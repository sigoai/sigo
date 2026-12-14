// Viewer display facts a mount reports to Host daemon, which reports them to core as FACTS while the mount holds a lease (SIGO-353):
// cell pixels (`cell`, revision 2) for pixel-size answers and default colors (`colors`, revision 7) for OSC 10/11/12 answers.
// Each goes when it changes and again when the mount (re)opens, since a fresh Host daemon stream knows neither, and only on a Host
// daemon whose revision accepts it: an older one decodes strictly and would close the channel.
import {
  TERMINAL_RECORDS_COLORS_VERSION,
  TERMINAL_RECORDS_REPLY_VERSION,
  type UpstreamRecord,
} from "@sigo/terminals/contract";

import type { ViewerColors } from "./channel-protocol.ts";

type Cell = { width: number; height: number };

export class MountFacts {
  readonly #mountId: number;
  readonly #revision: () => number | undefined;
  readonly #send: (record: UpstreamRecord) => void;
  /** Latest values from the main thread, and the values last sent on the current stream. */
  #cell: Cell | undefined;
  #sentCell: Cell | undefined;
  #colors: ViewerColors | undefined;
  #sentColors: ViewerColors | undefined;

  constructor(
    mountId: number,
    revision: () => number | undefined,
    send: (record: UpstreamRecord) => void,
  ) {
    this.#mountId = mountId;
    this.#revision = revision;
    this.#send = send;
  }

  setCell(cell: Cell) {
    this.#cell = cell;
    this.send();
  }

  setColors(colors: ViewerColors) {
    this.#colors = colors;
    this.send();
  }

  /** The mount was (re)opened on Host daemon: its new stream knows no facts yet. */
  reopened() {
    this.#sentCell = undefined;
    this.#sentColors = undefined;
    this.send();
  }

  /** Send every fact that changed since it was last sent and that the Host daemon revision accepts. */
  send() {
    const revision = this.#revision() ?? 0;
    const cell = this.#cell;
    if (
      cell &&
      cell.width >= 1 &&
      cell.height >= 1 &&
      revision >= TERMINAL_RECORDS_REPLY_VERSION &&
      (this.#sentCell?.width !== cell.width || this.#sentCell.height !== cell.height)
    ) {
      this.#sentCell = cell;
      this.#send({ kind: "cell", mountId: this.#mountId, ...cell });
    }
    const colors = this.#colors;
    const sent = this.#sentColors;
    if (
      colors &&
      revision >= TERMINAL_RECORDS_COLORS_VERSION &&
      (sent?.fg !== colors.fg || sent.bg !== colors.bg || sent.cursor !== colors.cursor)
    ) {
      this.#sentColors = colors;
      this.#send({ kind: "colors", mountId: this.#mountId, ...colors });
    }
  }
}
