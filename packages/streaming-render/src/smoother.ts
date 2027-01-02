import { graphemeSegments } from "unicode-segmenter/grapheme";

const GRAPHEME_INTERVAL_MS = 20;
const MAX_REVEAL_DELAY_MS = 300;
/** How long new text takes to reach its full color (BotReply board, design decision 0277). */
const FRESH_MS = 300;

interface RevealPoint {
  end: number;
  dueAt: number;
  readonly deadline: number;
}

export interface StreamingTextSnapshot {
  readonly text: string;
  readonly pending: boolean;
}

export type StreamingTextMode = "live" | "replay" | "hidden" | "reduced-motion";

export interface StreamingTextSmoother {
  /** Instant modes flush queued text and reveal new text as it arrives. */
  setMode(mode: StreamingTextMode): void;
  /** Flush the queue and display subsequent text immediately. */
  finish(): void;
  append(delta: string, now: number): void;
  read(now: number): StreamingTextSnapshot;
  /** How many code units at the end of what was read last came so lately that they are not in full color yet. */
  fresh(now: number): number;
}

function completeCodeUnitEnd(text: string): number {
  const last = text.charCodeAt(text.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? text.length - 1 : text.length;
}

/** Use one smoother per text part and supply milliseconds from the same monotonic clock. */
export function createStreamingTextSmoother(): StreamingTextSmoother {
  const native =
    typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
      ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
      : undefined;
  const segment = native ? (text: string) => native.segment(text) : graphemeSegments;
  let text = "";
  let tailStart: number | undefined = 0;
  let visibleEnd = 0;
  let settledEnd = 0;
  let revealed: { readonly end: number; readonly at: number }[] = [];
  let queue: RevealPoint[] = [];
  let next = 0;
  let mode: StreamingTextMode = "live";
  let finished = false;

  function flush(): void {
    visibleEnd = text.length;
    settledEnd = visibleEnd;
    revealed = [];
    queue = [];
    next = 0;
  }

  function advance(now: number): void {
    let point = queue[next];
    while (point && point.dueAt <= now) {
      visibleEnd = point.end;
      revealed.push({ end: point.end, at: point.dueAt });
      next++;
      point = queue[next];
    }
    if (!point && next > 0) {
      queue = [];
      next = 0;
    }
  }

  function schedule(ends: number[], now: number): void {
    if (ends.length === 0) return;
    advance(now);
    queue = queue.slice(next);
    next = 0;

    const deadline = now + MAX_REVEAL_DELAY_MS;
    const lastDue = queue.at(-1)?.dueAt;
    const firstInterval = lastDue === undefined ? 0 : 1;
    const firstDue = (lastDue ?? now) + firstInterval * GRAPHEME_INTERVAL_MS;
    if (firstDue + (ends.length - 1) * GRAPHEME_INTERVAL_MS <= deadline) {
      for (const [index, end] of ends.entries()) {
        queue.push({ end, dueAt: firstDue + index * GRAPHEME_INTERVAL_MS, deadline });
      }
      return;
    }

    // Repace the backlog together so a second burst does not pile up behind the first.
    for (const end of ends) queue.push({ end, dueAt: deadline, deadline });

    let step = GRAPHEME_INTERVAL_MS;
    for (const [index, point] of queue.entries()) {
      const intervals = index + firstInterval;
      if (intervals > 0) step = Math.min(step, (point.deadline - now) / intervals);
    }
    for (const [index, point] of queue.entries()) {
      point.dueAt = Math.min(point.dueAt, now + step * (index + firstInterval));
    }
  }

  function extendTail(end: number): void {
    const last = queue.at(-1);
    if (last) last.end = end;
    else visibleEnd = end;
  }

  function appendLive(delta: string, now: number): void {
    const previousEnd = completeCodeUnitEnd(text);
    if (tailStart === undefined) {
      const complete = text.slice(0, previousEnd);
      tailStart = native?.segment(complete).containing(previousEnd - 1)?.index ?? 0;
      if (!native) {
        for (const { index } of segment(complete)) tailStart = index;
      }
    }

    // The first cluster can extend the preceding chunk's final cluster.
    const start = tailStart;
    text += delta;
    const ends: number[] = [];
    for (const { index, segment: cluster } of segment(
      text.slice(start, completeCodeUnitEnd(text)),
    )) {
      tailStart = start + index;
      const end = tailStart + cluster.length;
      if (end <= previousEnd) continue;

      if (tailStart < previousEnd) extendTail(end);
      else ends.push(end);
    }
    schedule(ends, now);
  }

  return {
    setMode(nextMode) {
      mode = nextMode;
      if (mode !== "live") flush();
    },
    finish() {
      finished = true;
      flush();
    },
    append(delta, now) {
      if (mode === "live" && !finished) {
        appendLive(delta, now);
      } else {
        text += delta;
        tailStart = undefined;
        flush();
      }
    },
    read(now) {
      advance(now);
      return { text: text.slice(0, visibleEnd), pending: next < queue.length };
    },
    fresh(now) {
      const first = revealed.findIndex(({ at }) => at > now - FRESH_MS);
      const settled = first < 0 ? revealed.length : first;
      settledEnd = revealed[settled - 1]?.end ?? settledEnd;
      revealed = revealed.slice(settled);
      return visibleEnd - settledEnd;
    },
  };
}
