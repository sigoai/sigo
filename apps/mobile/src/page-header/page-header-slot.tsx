// Page-declared headers (SIGO-661, design decision 0125). A stack host declares a first-frame `PageHeader` so the
// native bar is visible from the first render (measured layouts such as the terminal viewport must not resize when
// the bar appears). The page itself often knows more (live terminal name, view switch, More menu); it refines the
// header by rendering `PageHeaderDeclaration` / calling `usePageHeader`, which replaces the host's fallback while
// the page is mounted. Pages without a host (tests, iPad panes without a stack) publish into nothing.
import { createContext, use, useLayoutEffect, useState } from "react";

import type { PageHeader } from "./page-header.ts";

type PublishPageHeader = (header: PageHeader | undefined) => void;

const PageHeaderSlotContext = createContext<PublishPageHeader | undefined>(undefined);

/** Provider stack hosts (and tests) wrap page content in to receive page-declared headers. */
export const PageHeaderSlotProvider = PageHeaderSlotContext;

/** Host side: the effective header is the page-declared one, else the host's first-frame `fallback`. */
export function usePageHeaderSlot(fallback: PageHeader | undefined) {
  const [declared, setDeclared] = useState<PageHeader | undefined>();
  return { header: declared ?? fallback, publish: setDeclared as PublishPageHeader };
}

/**
 * Page side: declares this page's header to the nearest stack host. Published in a layout effect so the refined
 * header lands before the frame is painted; cleared on unmount so the host falls back to its own header.
 */
export function usePageHeader(header: PageHeader | undefined): void {
  const publish = use(PageHeaderSlotContext);
  useLayoutEffect(() => {
    if (!publish) return;
    publish(header);
    return () => publish(undefined);
  }, [publish, header]);
}

/** Component form of `usePageHeader`, for screens that return early before their hooks would run. */
export function PageHeaderDeclaration({ header }: { readonly header: PageHeader | undefined }) {
  usePageHeader(header);
  return null;
}
