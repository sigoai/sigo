import type { TaskRow } from "@sigo/tasks/contract";
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import {
  Fragment,
  useCallback,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { useRem, useRemeasureOnRem } from "../../ui/hooks/use-rem.ts";

const VIRTUAL_COLUMN_THRESHOLD = 50;
/** About one card in rem, until it is measured. */
const CARD_REM = 6.75;
const GAP_KEY = "board-landing-gap";

interface ColumnCardsProps {
  readonly tasks: readonly TaskRow[];
  readonly renderCard: (task: TaskRow) => ReactNode;
  readonly gapBeforeTaskId?: string | undefined;
  readonly renderGap?: (() => ReactNode) | undefined;
  readonly gapHeight?: number | undefined;
  readonly pinnedTaskIds?: ReadonlySet<string> | undefined;
  readonly revealTaskId?: string | undefined;
  /** With it, a card is revealed once for each value, and the person can scroll away from it. */
  readonly revealOnceFor?: string | undefined;
}

const scrollClass =
  "flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto px-1.5 pt-1 pb-[calc(--spacing(2)+var(--waiting-card,0rem))]";

/** Runs `reveal` for a new target, and again when other cards come, so a moved card is found where it lands. */
function useReveal(
  { revealTaskId, revealOnceFor }: Pick<ColumnCardsProps, "revealTaskId" | "revealOnceFor">,
  cards: readonly (TaskRow | null)[],
  reveal: (taskId: string) => void,
) {
  const revealed = useRef<string>(undefined);
  const run = useEffectEvent(reveal);
  useLayoutEffect(() => {
    const once =
      revealTaskId && revealOnceFor !== undefined ? `${revealTaskId}:${revealOnceFor}` : undefined;
    const isDone = once !== undefined && once === revealed.current;
    revealed.current = once;
    if (revealTaskId && !isDone) run(revealTaskId);
  }, [cards, revealTaskId, revealOnceFor]);
}

export function TaskBoardColumnCards(props: ColumnCardsProps) {
  const scroll = useRef<HTMLDivElement>(null);
  useReveal(props, props.tasks, (taskId) => {
    const card = Array.from(
      scroll.current?.querySelectorAll<HTMLElement>("[data-task-board-card]") ?? [],
    ).find((element) => element.dataset.taskId === taskId);
    card?.scrollIntoView({ block: "nearest", inline: "nearest" });
  });
  if (props.tasks.length >= VIRTUAL_COLUMN_THRESHOLD) return <VirtualColumnCards {...props} />;
  const { tasks, renderGap, gapBeforeTaskId, renderCard } = props;
  return (
    <div ref={scroll} className={scrollClass}>
      {tasks.map((task) => (
        <Fragment key={task.id}>
          {renderGap && gapBeforeTaskId === task.id && renderGap()}
          {renderCard(task)}
        </Fragment>
      ))}
      {renderGap && !gapBeforeTaskId && renderGap()}
    </div>
  );
}

function VirtualColumnCards({
  tasks,
  renderCard,
  gapBeforeTaskId,
  renderGap,
  gapHeight,
  pinnedTaskIds,
  revealTaskId,
  revealOnceFor,
}: ColumnCardsProps) {
  const scroll = useRef<HTMLDivElement>(null);
  const [focusedTaskId, setFocusedTaskId] = useState<string>();
  const rem = useRem();
  const hasGap = renderGap !== undefined;
  // SIGO-1089 profiled 1,000 cards at 60fps with bounded mounted rows. TanStack Virtual's
  // incompatible-library hook opts out of React Compiler and caches measurements by these option identities.
  const items = useMemo(() => {
    if (!hasGap) return tasks;
    const before = gapBeforeTaskId
      ? tasks.findIndex((task) => task.id === gapBeforeTaskId)
      : tasks.length;
    const index = before >= 0 ? before : tasks.length;
    return [...tasks.slice(0, index), null, ...tasks.slice(index)];
  }, [tasks, hasGap, gapBeforeTaskId]);
  const getItemKey = useCallback((index: number) => items[index]?.id ?? GAP_KEY, [items]);
  const estimateSize = useCallback(
    (index: number) => (items[index] === null ? (gapHeight ?? CARD_REM * rem) : CARD_REM * rem),
    [items, gapHeight, rem],
  );
  const pinned = useMemo(
    () =>
      items.flatMap((task, index) =>
        task && (task.id === focusedTaskId || pinnedTaskIds?.has(task.id)) ? [index] : [],
      ),
    [items, focusedTaskId, pinnedTaskIds],
  );
  const rangeExtractor = useCallback(
    (range: Parameters<typeof defaultRangeExtractor>[0]) =>
      [...new Set([...defaultRangeExtractor(range), ...pinned])].sort((a, b) => a - b),
    [pinned],
  );
  // oxlint-disable-next-line react-hooks-js/incompatible-library, react/incompatible-library -- TanStack Virtual owns measured sizes; no virtualizer methods are passed to memoized children.
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scroll.current,
    getItemKey,
    estimateSize,
    rangeExtractor,
    overscan: 5,
    initialRect: { width: 320, height: 640 },
  });
  useRemeasureOnRem(virtualizer, rem);
  useReveal({ revealTaskId, revealOnceFor }, items, (taskId) => {
    const index = items.findIndex((task) => task?.id === taskId);
    if (index >= 0) {
      scroll.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
      virtualizer.scrollToIndex(index, { align: "auto" });
    }
  });
  return (
    <div
      ref={scroll}
      className={scrollClass}
      onFocusCapture={(event) =>
        setFocusedTaskId(
          event.target.closest<HTMLElement>("[data-task-board-card]")?.dataset.taskId,
        )
      }
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocusedTaskId(undefined);
      }}
    >
      <div className="relative w-full flex-none" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((row) => {
          const task = items[row.index];
          return (
            <div
              key={row.key}
              data-index={row.index}
              ref={virtualizer.measureElement}
              className="absolute left-0 w-full pb-1.5"
              style={{ top: row.start }}
            >
              {task ? renderCard(task) : renderGap?.()}
            </div>
          );
        })}
      </div>
    </div>
  );
}
