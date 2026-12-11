// Page header slot (SIGO-657, design decision 0125): lets a pushed page refine the native bar its stack host
// declared, for header parts only the page knows (live terminal title, view switch and More menu, the Bot chat name
// capsule, hiding the bar in landscape with the keyboard up). The host keeps declaring a visible header from the
// first frame, so the bar never appears late and measured content below it (the terminal viewport) does not jump;
// the page only patches fields on top, before paint.
//
// Usage:
// - Host: `const { header, publish } = usePageHeaderSlotHost(baseHeader)`, render the merged `header`, and wrap
//   the page in `<PageHeaderSlotProvider publish={publish} barInset={...}>` (`publish={undefined}` = no bar).
// - Page: `const { hosted, barInset } = usePageHeader(patch)`, or `<PageHeaderDeclaration header={patch} />` from
//   screens that return early before their hooks run. When `hosted` is false the page has no native bar (tests,
//   the iPad split detail) and keeps drawing its in-content header.
import { createContext, use, useLayoutEffect, useState, type ReactNode } from "react";

import type { PageHeader } from "./page-header.ts";

/** Header fields a page overrides on top of its host's declaration; `undefined` publishes nothing. */
export type PageHeaderPatch = Partial<PageHeader>;

/** Applies `patch` to the host's bar and returns a cleanup that restores the host's own declaration. */
export type PublishPageHeader = (patch: PageHeaderPatch) => () => void;

// Two contexts so the page only re-renders when the bar inset changes: `publish` is stable for the host's lifetime.
const PublishContext = createContext<PublishPageHeader | undefined>(undefined);
const BarInsetContext = createContext(0);

/**
 * Host side: merges the published patches into the host-declared header, in publish order. Several pages may share
 * one host (the iPad sidebar column: the home shell publishes the search field, Inbox its filter and Settings).
 */
export function usePageHeaderSlotHost(base: PageHeader | undefined): {
  readonly header: PageHeader | undefined;
  readonly publish: PublishPageHeader;
} {
  const [patches, setPatches] = useState<readonly PublishedPatch[]>([]);
  const [publish] = useState<PublishPageHeader>(() => {
    let next = 0;
    return (patch: PageHeaderPatch) => {
      const id = next++;
      setPatches((current) => [...current, { id, patch }]);
      return () => setPatches((current) => current.filter((entry) => entry.id !== id));
    };
  });
  const header =
    base === undefined || patches.length === 0
      ? base
      : (Object.assign({}, base, ...patches.map((entry) => entry.patch)) as PageHeader);
  return { header, publish };
}

interface PublishedPatch {
  readonly id: number;
  readonly patch: PageHeaderPatch;
}

/**
 * Wraps a hosted page. `barInset` is the height of the pinned bar content scrolls under (iOS, content behind the
 * bar), in points; 0 when content is laid out below the bar or the bar is hidden.
 */
export function PageHeaderSlotProvider({
  publish,
  barInset = 0,
  children,
}: {
  readonly publish: PublishPageHeader | undefined;
  readonly barInset?: number;
  readonly children: ReactNode;
}) {
  return (
    <PublishContext value={publish}>
      <BarInsetContext value={barInset}>{children}</BarInsetContext>
    </PublishContext>
  );
}

/**
 * Page side: publishes `patch` into the enclosing stack host's native bar before paint and withdraws it on unmount.
 * Returns whether a native bar hosts the page (otherwise the page draws its own header) and the bar inset to add
 * when scrolling a row to the top edge so the bar does not cover it.
 */
export function usePageHeader(patch: PageHeaderPatch | undefined): {
  readonly hosted: boolean;
  readonly barInset: number;
} {
  const publish = use(PublishContext);
  const barInset = use(BarInsetContext);
  useLayoutEffect(() => (patch === undefined ? undefined : publish?.(patch)), [publish, patch]);
  return { hosted: publish !== undefined, barInset };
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
