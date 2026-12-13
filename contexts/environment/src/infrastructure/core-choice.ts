import type { CoreCandidate, CoreSelectOutcome, CoreSource, CoreState } from "../contract.ts";
import {
  coreSocketPathSchema,
  listCoreCandidates,
  reportCores,
  saveCoreSelection,
} from "./core-source.ts";

// Core selection ("Change" on first launch, "Switch socket" when core is unreachable): provided by Host daemon via the Local owner API.
// The selection is written to the state directory; Host daemon resolves the source on each connect in order: HC_SOCKET -> saved selection -> local scan.

/** When the source itself is a local scan, reuse those scan results for candidates instead of scanning twice. */
function scannedBy(source: CoreSource): { scanned?: readonly string[] } {
  return source.kind === "scanned" ? { scanned: source.sockets } : {};
}

export interface CoreChoiceOptions {
  stateDirectory: string;
  /** Current core source (always "explicit" when given a fixed list). */
  source: () => Promise<CoreSource>;
  /** Called after the selection is written: aborts streams to the old core so the next connection re-resolves the source. */
  onSelect: (socket: string) => void;
}

export class CoreChoice {
  readonly #options: CoreChoiceOptions;

  constructor(options: CoreChoiceOptions) {
    this.#options = options;
  }

  async state(signal?: AbortSignal): Promise<CoreState> {
    const source = await this.#options.source();
    const [current, candidates] = await Promise.all([
      reportCores(source, signal),
      listCoreCandidates({ ...scannedBy(source), ...(signal && { signal }) }),
    ]);
    return { current, candidates };
  }

  /**
   * Save the selection. Only accepts candidates found by local scan; rejects immediately if the core is pinned
   * by HC_SOCKET or startup arguments since saving would have no effect. Saves even if the selected core is
   * currently unreachable; the "Core unreachable" view reports it and lets the user pick another. `input` is
   * external input and throws `TypeError` if not an absolute path.
   */
  async select(input: string): Promise<CoreSelectOutcome> {
    const socket = coreSocketPathSchema.safeParse(input);
    if (!socket.success) throw new TypeError("Invalid core socket.");
    const source = await this.#options.source();
    if (source.kind === "explicit") return "explicit";
    const candidates: CoreCandidate[] = await listCoreCandidates(scannedBy(source));
    if (!candidates.some((candidate) => candidate.socket === socket.data)) return "not_found";
    saveCoreSelection(this.#options.stateDirectory, socket.data);
    this.#options.onSelect(socket.data);
    return "selected";
  }
}
