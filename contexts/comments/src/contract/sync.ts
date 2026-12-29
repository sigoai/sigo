import type { WorkspaceSyncContractPart } from "@sigo/workspaces/contract";
import { z } from "zod";

import {
  SET_COMMENT_REACTION_MUTATION,
  COMMENT_REACTIONS_COLLECTION,
  setCommentReactionInputSchema,
  commentReactionSchema,
} from "./comment-reactions.ts";
import {
  DELETE_COMMENT_MUTATION,
  EDIT_COMMENT_MUTATION,
  POST_COMMENT_MUTATION,
  RESTORE_COMMENT_MUTATION,
  SET_COMMENT_THREAD_RESOLUTION_MUTATION,
  COMMENTS_COLLECTION,
  COMMENT_THREADS_COLLECTION,
  changeCommentResultSchema,
  deleteCommentResultSchema,
  editCommentInputSchema,
  postCommentInputSchema,
  postCommentResultSchema,
  commentIdInputSchema,
  setCommentThreadResolutionInputSchema,
  setCommentThreadResolutionResultSchema,
  commentSchema,
  commentThreadSchema,
} from "./comments.ts";

export const COMMENT_COLLECTIONS: WorkspaceSyncContractPart["collections"] = {
  [COMMENT_THREADS_COLLECTION]: commentThreadSchema,
  [COMMENTS_COLLECTION]: commentSchema,
  [COMMENT_REACTIONS_COLLECTION]: commentReactionSchema,
} as const;

export function commentMutations(attribution: z.ZodType): WorkspaceSyncContractPart["mutations"] {
  return {
    [POST_COMMENT_MUTATION]: {
      minimumRole: "guest",
      input: postCommentInputSchema,
      attribution,
      result: postCommentResultSchema,
    },
    [EDIT_COMMENT_MUTATION]: {
      minimumRole: "guest",
      input: editCommentInputSchema,
      attribution,
      result: changeCommentResultSchema,
    },
    [DELETE_COMMENT_MUTATION]: {
      minimumRole: "guest",
      input: commentIdInputSchema,
      attribution,
      result: deleteCommentResultSchema,
    },
    [RESTORE_COMMENT_MUTATION]: {
      minimumRole: "guest",
      input: commentIdInputSchema,
      attribution,
      result: changeCommentResultSchema,
    },
    [SET_COMMENT_THREAD_RESOLUTION_MUTATION]: {
      minimumRole: "guest",
      input: setCommentThreadResolutionInputSchema,
      attribution,
      result: setCommentThreadResolutionResultSchema,
    },
    [SET_COMMENT_REACTION_MUTATION]: {
      minimumRole: "guest",
      input: setCommentReactionInputSchema,
      attribution,
      result: z.null(),
    },
  };
}
