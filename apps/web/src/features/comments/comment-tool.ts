/**
 * A round button that is seen under the pointer, and while it or the one beside it has the focus or is open.
 * It carries `data-comment-tool`.
 */
export const COMMENT_TOOL_CLASS =
  "grid size-6 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent p-0 text-fg-muted opacity-0 outline-none group-hover/comment:opacity-100 group-has-[[data-comment-tool]:focus-visible]/comment:opacity-100 group-has-[[data-comment-tool][data-state=open]]/comment:opacity-100 hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus data-[state=open]:bg-fill-selected pointer-coarse:opacity-100";
