// Page header slot (SIGO-657, design decision 0126): lets a pushed page refine the native bar its stack host
// declared, for header parts only the page knows (live terminal title, view switch and More menu, the Bot chat name
// capsule, hiding the bar in landscape with the keyboard up). The host keeps declaring a visible header from the
// first frame, so the bar never appears late and measured content below it (the terminal viewport) does not jump;
// the page only patches fields on top, before paint.
//
// Usage:
// - Host: `const { header, slots } = usePageHeaderSlotHost(baseHeader)`, render the merged `header`, and wrap
//   the page in `<PageHeaderSlotProvider slots={slots} barInset={...}>` (`slots={undefined}` = no bar).
// - Page: `const { hosted, barInset } = usePageHeader(patch)`, or `<PageHeaderDeclaration header={patch} />` from
//   screens that return early before their hooks run. When `hosted` is false the page has no native bar (tests,
//   the iPad split detail) and keeps drawing its in-content header.
import { createContext, use, useId, useLayoutEffect, useState, type ReactNode } from "react";

import type { PageHeader } from "./page-header.ts";

/** Header fields a page overrides on top of its host's declaration; `undefined` publishes nothing. */
export type PageHeaderPatch = Partial<PageHeader>;

/**
 * The host's patch slots. Each publishing page owns one slot, keyed by a stable per-page id: re-publishing replaces
 * the slot's patch in place, so a page that builds a new patch object every render keeps its merge position.
 */
export interface PageHeaderSlots {
  /** Sets the patch of `slotId`, appending the slot on its first publish. */
  readonly publish: (slotId: string, patch: PageHeaderPatch) => void;
  /** Removes the slot, restoring the fields it overrode. */
  readonly withdraw: (slotId: string) => void;
}

// Two contexts so the page only re-renders when the bar inset changes: `slots` is stable for the host's lifetime.
const SlotsContext = createContext<PageHeaderSlots | undefined>(undefined);
const BarInsetContext = createContext(0);

interface Slot {
  readonly id: string;
  readonly patch: PageHeaderPatch;
}

/** Whether two patches set the same fields to the same values (by `Object.is`), so publishing would change nothing. */
function samePatch(a: PageHeaderPatch, b: PageHeaderPatch): boolean {
  const keys = Object.keys(a) as (keyof PageHeader)[];
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && Object.is(a[key], b[key]))
  );
}

function withSlot(slots: readonly Slot[], id: string, patch: PageHeaderPatch): readonly Slot[] {
  const current = slots.find((slot) => slot.id === id);
  if (current === undefined) return [...slots, { id, patch }];
  if (samePatch(current.patch, patch)) return slots;
  return slots.map((slot) => (slot === current ? { id, patch } : slot));
}

/** Applies the patches over a copy of `base`, later slots winning. */
function mergeHeader(base: PageHeader, slots: readonly Slot[]): PageHeader {
  const header: PageHeader = { ...base };
  for (const { patch } of slots) Object.assign<PageHeader, PageHeaderPatch>(header, patch);
  return header;
}

/**
 * Host side: merges the published patches into the host-declared header, in first-publish order. Several pages may
 * share one host (the iPad sidebar column: the home shell publishes the search field, Inbox its filter and Settings).
 */
export function usePageHeaderSlotHost(base: PageHeader | undefined): {
  readonly header: PageHeader | undefined;
  readonly slots: PageHeaderSlots;
} {
  const [published, setPublished] = useState<readonly Slot[]>([]);
  const [slots] = useState<PageHeaderSlots>(() => ({
    publish: (slotId, patch) => setPublished((current) => withSlot(current, slotId, patch)),
    withdraw: (slotId) =>
      setPublished((current) =>
        current.some((slot) => slot.id === slotId)
          ? current.filter((slot) => slot.id !== slotId)
          : current,
      ),
  }));
  const header = base === undefined ? base : mergeHeader(base, published);
  return { header, slots };
}

/**
 * Wraps a hosted page. `barInset` is the height of the pinned bar content scrolls under (iOS, content behind the
 * bar), in points; 0 when content is laid out below the bar or the bar is hidden.
 */
export function PageHeaderSlotProvider({
  slots,
  barInset = 0,
  children,
}: {
  /** `undefined`: the page has no native bar. */
  readonly slots: PageHeaderSlots | undefined;
  readonly barInset?: number;
  readonly children: ReactNode;
}) {
  return (
    <SlotsContext value={slots}>
      <BarInsetContext value={barInset}>{children}</BarInsetContext>
    </SlotsContext>
  );
}

/**
 * Page side: publishes `patch` into the enclosing stack host's native bar before paint and withdraws it on unmount
 * (or when `patch` becomes `undefined`). Returns whether a native bar hosts the page (otherwise the page draws its
 * own header) and the bar inset to add when scrolling a row to the top edge so the bar does not cover it.
 */
export function usePageHeader(patch: PageHeaderPatch | undefined): {
  readonly hosted: boolean;
  readonly barInset: number;
} {
  const slots = use(SlotsContext);
  const barInset = use(BarInsetContext);
  const slotId = useId();
  useLayoutEffect(() => {
    if (patch === undefined) slots?.withdraw(slotId);
    else slots?.publish(slotId, patch);
  }, [slots, slotId, patch]);
  useLayoutEffect(() => () => slots?.withdraw(slotId), [slots, slotId]);
  return { hosted: slots !== undefined, barInset };
}

/** Component form of `usePageHeader`, for screens that return early before their hooks would run. */
export function PageHeaderDeclaration({
  header,
}: {
  readonly header: PageHeaderPatch | undefined;
}) {
  usePageHeader(header);
  return null;
}
