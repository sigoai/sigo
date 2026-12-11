// Page header slot (SIGO-659, design decision 0125): lets a pushed page refine the native bar its stack host
// declared, for header parts that only the page knows (e.g. the Bot chat name capsule, which needs the loaded Bot
// and opens the page's own Bot home sheet). The host keeps declaring a visible header from the first frame, so the
// bar never appears late and measured content below it does not jump; the page only patches fields on top.
//
// Usage:
// - Host: `const { header, publish } = usePageHeaderSlotHost(baseHeader)`, render the merged `header`, and wrap
//   the page in `<PageHeaderSlotProvider publish={publish} barInset={...}>` (`publish={undefined}` = no bar).
// - Page: `const { hosted } = usePublishPageHeader(patch)`; when `hosted` is false the page has no native bar
//   (e.g. the iPad split detail until SIGO-663) and keeps drawing its in-content header.
import { createContext, use, useLayoutEffect, useState, type ReactNode } from "react";

import type { PageHeader } from "./page-header.ts";

/** Header fields a page may override on top of its host's declaration. */
export type PageHeaderPatch = Partial<
  Pick<PageHeader, "title" | "titleView" | "left" | "right" | "scrolled">
>;

type Publish = (patch: PageHeaderPatch) => () => void;

// Two contexts so the page only re-renders when the bar inset changes: `publish` is stable for the host's lifetime.
const PublishContext = createContext<Publish | undefined>(undefined);
const BarInsetContext = createContext(0);

/** Host side: merges the page's published patch into the host-declared header. */
export function usePageHeaderSlotHost(base: PageHeader | undefined): {
  readonly header: PageHeader | undefined;
  readonly publish: Publish;
} {
  const [patch, setPatch] = useState<PageHeaderPatch | undefined>(undefined);
  const [publish] = useState<Publish>(() => (next: PageHeaderPatch) => {
    setPatch(next);
    return () => setPatch(undefined);
  });
  const header = base === undefined || patch === undefined ? base : { ...base, ...patch };
  return { header, publish };
}

/**
 * Wraps a hosted page. `barInset` is the height of the pinned bar content scrolls under (iOS, content behind the
 * bar), in points; 0 when content is laid out below the bar.
 */
export function PageHeaderSlotProvider({
  publish,
  barInset,
  children,
}: {
  readonly publish: Publish | undefined;
  readonly barInset: number;
  readonly children: ReactNode;
}) {
  return (
    <PublishContext value={publish}>
      <BarInsetContext value={barInset}>{children}</BarInsetContext>
    </PublishContext>
  );
}

/**
 * Page side: publishes `patch` into the enclosing stack host's native bar before paint. Returns whether a native
 * bar hosts the page (otherwise the page draws its own header) and the bar inset to add when scrolling a row to
 * the top edge so the bar does not cover it.
 */
export function usePublishPageHeader(patch: PageHeaderPatch): {
  readonly hosted: boolean;
  readonly barInset: number;
} {
  const publish = use(PublishContext);
  const barInset = use(BarInsetContext);
  useLayoutEffect(() => publish?.(patch), [publish, patch]);
  return { hosted: publish !== undefined, barInset };
}
