/** A comment as a link names it. */
export interface CommentAddress {
  readonly id: string;
  /** Where the comment was said. It is still known when the comment itself is gone. */
  readonly threadId: string | undefined;
}

/** The first comment has the id of its thread. A reply is `<thread>.<comment>`. */
export function formatCommentAddress(threadId: string, id: string): string {
  return id === threadId ? id : `${threadId}.${id}`;
}

export function parseCommentAddress(address: string): CommentAddress {
  const at = address.indexOf(".");
  return at < 0
    ? { id: address, threadId: undefined }
    : { id: address.slice(at + 1), threadId: address.slice(0, at) };
}
