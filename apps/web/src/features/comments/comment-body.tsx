import { normalizeCalloutVariant } from "@sigo/collab/schema";
import { toJsxRuntime, type Components } from "hast-util-to-jsx-runtime";
import {
  useLayoutEffect,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type FocusEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";

import { ReplyCodeBlock } from "../../ui/code/markdown-pre.tsx";
import { safeUrl } from "../../ui/code/reply-links.ts";
import { CalloutIcon } from "../documents/collab-block-views.tsx";
import { commentTree } from "./comment-tree.ts";

function Link({ href = "", children }: { href?: string; children?: ReactNode }) {
  const url = safeUrl(href)?.href;
  if (!url) return <span>{children}</span>;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

function Callout({
  children,
  "data-variant": variant,
}: {
  children?: ReactNode;
  "data-variant"?: unknown;
}) {
  return (
    <div className="sigo-collab-callout">
      <CalloutIcon variant={normalizeCalloutVariant(variant)} />
      <div className="sigo-collab-callout-body min-w-0 flex-1">{children}</div>
    </div>
  );
}

function Table({ children }: { children?: ReactNode }) {
  return (
    // A focusable region scrolls with the keyboard.
    <div role="region" aria-label="Table" tabIndex={0} className="tableWrapper">
      <table>{children}</table>
    </div>
  );
}

function Checkbox({ checked, "aria-label": label }: ComponentPropsWithoutRef<"input">) {
  return <input type="checkbox" checked={checked} disabled readOnly aria-label={label} />;
}

const COMPONENTS: Partial<Components> = {
  a: Link,
  aside: Callout,
  input: Checkbox,
  pre: ({ children }) => <ReplyCodeBlock>{children}</ReplyCodeBlock>,
  table: Table,
};

/** Whether the text is longer than the eight lines it is cut to. Known before the first paint, so nothing jumps. */
function useIsLong() {
  const frame = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const outer = frame.current;
    const inner = content.current;
    if (!outer || !inner) return;
    const measure = () => {
      const limit = Number.parseFloat(getComputedStyle(outer).maxHeight);
      // Expanded, there is no limit to compare with: it stays long until it is folded again.
      if (Number.isFinite(limit)) setLong(inner.offsetHeight > Math.ceil(limit));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(inner);
    return () => observer.disconnect();
  }, []);
  return { frame, content, long };
}

/** The Markdown text of a comment, read only (TaskActivity board, decision 0215). */
export function CommentBody({ markdown }: { readonly markdown: string }) {
  const { frame, content, long } = useIsLong();
  const toggle = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);

  function onToggle() {
    flushSync(() => setExpanded(!expanded));
    // Folding a long comment must not leave the reader somewhere further down the page.
    toggle.current?.scrollIntoView({ block: "nearest" });
  }

  function onFocus(event: FocusEvent<HTMLDivElement>) {
    // Tab can reach a link in the part that is cut off. The browser has scrolled to it by now, so measure in the text.
    const top = content.current?.getBoundingClientRect().top ?? 0;
    const end = event.target.getBoundingClientRect().bottom - top;
    if (long && end > event.currentTarget.clientHeight) setExpanded(true);
  }

  return (
    <div data-slot="comment-body">
      <div
        ref={frame}
        data-folded={expanded ? undefined : long ? "cut" : "fits"}
        onFocus={onFocus}
        className="sigo-collab-editor sigo-comment-text sigo-comment-body"
      >
        <div ref={content} className="sigo-rich-text">
          {toJsxRuntime(commentTree(markdown), {
            Fragment,
            jsx,
            jsxs,
            components: COMPONENTS,
            ignoreInvalidStyle: true,
          })}
        </div>
      </div>
      {long && (
        <button
          ref={toggle}
          type="button"
          aria-expanded={expanded}
          onClick={onToggle}
          className="mt-0.5 -ml-2 h-7 cursor-pointer rounded-capsule border-0 bg-transparent px-2 text-label text-fg-muted hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
        >
          {expanded ? "Show less" : "Show all"}
        </button>
      )}
    </div>
  );
}
