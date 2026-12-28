import {
  normalizeCalloutVariant,
  normalizeCollabMentionKind,
  readAttachmentPath,
} from "@sigo/collab/schema";
import { toJsxRuntime, type Components } from "hast-util-to-jsx-runtime";
import {
  useLayoutEffect,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type FocusEvent,
  type ReactNode,
  type UIEvent,
} from "react";
import { flushSync } from "react-dom";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";

import { ReplyCodeBlock } from "../../ui/code/markdown-pre.tsx";
import { safeUrl } from "../../ui/code/reply-links.ts";
import { CalloutIcon } from "../documents/collab-block-views.tsx";
import {
  CommentAttachmentList,
  CommentImage,
  useSaveCommentFile,
} from "./comment-attachment-list.tsx";
import { splitCommentAttachments } from "./comment-attachments.ts";
import { CommentMention } from "./comment-mention.tsx";
import { commentTree } from "./comment-tree.ts";

/** An upload in the middle of a sentence. The page cannot open its address without the credential. */
function FileLink({ url, children }: { readonly url: string; readonly children?: ReactNode }) {
  const name = typeof children === "string" ? children : "file";
  const { save } = useSaveCommentFile(name, url);
  if (!save) return <span>{children}</span>;
  return (
    <button
      type="button"
      data-slot="comment-file-link"
      title="Download"
      onClick={save}
      className="cursor-pointer border-0 bg-transparent p-0 text-left text-accent underline underline-offset-2"
    >
      {children}
    </button>
  );
}

function Link({ href = "", children }: { href?: string; children?: ReactNode }) {
  const upload = readAttachmentPath(href);
  if (upload) return <FileLink url={upload}>{children}</FileLink>;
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

/** An upload between the lines of the text. Other images are links, so that nobody learns who reads them. */
function Picture({ src = "", alt = "" }: ComponentPropsWithoutRef<"img">) {
  return <CommentImage url={src} name={alt || "image"} />;
}

/** The only `span` in the tree of a comment is a mention. */
function Mention({
  "data-mention-kind": kind,
  "data-mention-id": targetId = "",
  "data-mention-label": label = "",
}: {
  "data-mention-kind"?: unknown;
  "data-mention-id"?: string;
  "data-mention-label"?: string;
}) {
  return (
    <CommentMention kind={normalizeCollabMentionKind(kind)} targetId={targetId} label={label} />
  );
}

const COMPONENTS: Partial<Components> = {
  a: Link,
  aside: Callout,
  img: Picture,
  input: Checkbox,
  pre: ({ children }) => <ReplyCodeBlock>{children}</ReplyCodeBlock>,
  span: Mention,
  table: Table,
};

/** As many as `max-height` in comments.css leaves. */
const FOLDED_LINES = 8;

/** Whether the text is longer than the eight lines it is cut to. Known before the first paint, so nothing jumps. */
function useIsLong() {
  const content = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const inner = content.current;
    if (!inner) return;
    const measure = () => {
      const lineHeight = Number.parseFloat(getComputedStyle(inner).lineHeight);
      setLong(inner.offsetHeight > Math.ceil(FOLDED_LINES * lineHeight));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(inner);
    return () => observer.disconnect();
  }, []);
  return { content, long };
}

function scrollParent(element: Element): Element | null {
  const parent = element.parentElement;
  if (!parent || /auto|scroll/.test(getComputedStyle(parent).overflowY)) return parent;
  return scrollParent(parent);
}

interface CommentBodyProps {
  readonly markdown: string;
  /** Someone was led to this comment, so it is not cut. */
  readonly whole?: boolean;
}

/** The Markdown text of a comment, read only, and its files (TaskActivity board, decision 0215). */
export function CommentBody({ markdown, whole = false }: CommentBodyProps) {
  const { text, attachments } = splitCommentAttachments(markdown);
  return (
    <>
      {text && <CommentText markdown={text} whole={whole} />}
      <CommentAttachmentList attachments={attachments} />
    </>
  );
}

function CommentText({ markdown, whole = false }: CommentBodyProps) {
  const { content, long } = useIsLong();
  const toggle = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(whole);
  const [wasWhole, setWasWhole] = useState(whole);
  if (whole !== wasWhole) {
    setWasWhole(whole);
    if (whole) setExpanded(true);
  }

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

  function onScroll(event: UIEvent<HTMLDivElement>) {
    // Nobody can scroll the cut text by hand. The page search of the browser and a selection do, to show
    // what is in the part that is cut off.
    const text = event.currentTarget;
    const hidden = text.scrollTop;
    if (hidden === 0) return;
    flushSync(() => setExpanded(true));
    text.scrollTop = 0;
    scrollParent(text)?.scrollBy(0, hidden);
  }

  return (
    <div data-slot="comment-body">
      <div
        data-folded={expanded ? undefined : long ? "cut" : "fits"}
        onFocus={onFocus}
        onScroll={onScroll}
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
