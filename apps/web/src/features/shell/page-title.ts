import { useLayoutEffect } from "react";

/** A section, such as the Tasks of a Workspace, names the tab until a page in it has a name of its own. */
export type TitleOwner = "section" | "page";

const titles = new Map<symbol, { readonly title: string; readonly owner: TitleOwner }>();
let base = "";

function show() {
  const all = [...titles.values()];
  const front = all.findLast(({ owner }) => owner === "page") ?? all.at(-1);
  document.title = front?.title ?? base;
}

/**
 * Names the browser tab while the page is mounted, and gives the former title back once no page names it. The effects
 * of a page and of its section run in an order that React chooses, so the owner decides which title shows.
 */
export function usePageTitle(title: string | undefined, owner: TitleOwner = "page") {
  useLayoutEffect(() => {
    if (!title) return;
    if (titles.size === 0) base = document.title;
    const key = Symbol(title);
    titles.set(key, { title, owner });
    show();
    return () => {
      titles.delete(key);
      show();
    };
  }, [title, owner]);
}

/** Names the browser tab after a Space, a terminal or a Bot. No name sets none. */
export function usePlaceTitle(name: string | undefined) {
  usePageTitle(name && `${name} - Sigo`);
}
