import type { WorkspaceSyncSession } from "@sigo/workspaces/client";
import { uuidv7 } from "@sigo/workspaces/contract";

import type { CommentSubject } from "../contract/comments.ts";
import {
  SET_FOLLOWING_MUTATION,
  COMMENT_FOLLOWERS_COLLECTION,
  setFollowingResultSchema,
  followerId,
  type SetFollowingInput,
} from "../contract/followers.ts";
import { followersCollectionDescriptor } from "./collections.ts";

export interface FollowersState {
  readonly accountIds: ReadonlySet<string>;
  /** Nobody is missing. Until then, a person who is not in it may follow the subject all the same. */
  readonly known: boolean;
}

/** Who follows one subject, in the shape of a store. It is read and live while somebody subscribes. */
export interface Followers {
  getState(): FollowersState;
  getInitialState(): FollowersState;
  subscribe(listener: () => void): () => void;
}

export function createFollowers(session: WorkspaceSyncSession, subject: CommentSubject): Followers {
  const partition = session.getPartition(subject.id);
  const followers = partition.getCollection(followersCollectionDescriptor);
  let current: FollowersState = { accountIds: new Set(), known: false };
  function getState() {
    const known = partition.isLoaded();
    const accountIds = new Set(
      followers
        .list()
        .filter((row) => row.subject.kind === subject.kind)
        .map(({ accountId }) => accountId),
    );
    // The partition also changes with every comment.
    const isSame =
      known === current.known &&
      accountIds.size === current.accountIds.size &&
      [...accountIds].every((id) => current.accountIds.has(id));
    if (!isSame) current = { accountIds, known };
    return current;
  }
  return {
    getState,
    getInitialState: getState,
    subscribe: (listener) => partition.open(listener),
  };
}

/** Follows a subject or stops at once, and tells the Service when it can be reached. */
export function setFollowingOptimistically(
  session: WorkspaceSyncSession,
  input: SetFollowingInput & { readonly accountId: string },
): Promise<boolean> {
  const { subject, following, accountId } = input;
  const id = followerId(subject, accountId);
  const payload: SetFollowingInput = { subject, following };
  return session
    .mutate({
      mutationId: uuidv7(),
      type: SET_FOLLOWING_MUTATION,
      payload,
      optimistic: [
        following
          ? {
              collection: COMMENT_FOLLOWERS_COLLECTION,
              op: "upsert",
              item: { id, subject, accountId },
            }
          : { collection: COMMENT_FOLLOWERS_COLLECTION, op: "delete", id },
      ],
    })
    .then((ack) => setFollowingResultSchema.parse(ack.result).following);
}
