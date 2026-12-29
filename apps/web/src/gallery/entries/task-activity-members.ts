import type { CommentReferences } from "../../features/comments/comment-references.ts";

/** The members on the TaskActivity board, the people of its Task first. */
export const BOARD_MEMBERS: CommentReferences = {
  excludedMentionId: "zio-314",
  people: ["Mei", "Leen", "zio-314", "Ana", "Ken", "Sam"].map((name) => ({
    id: name,
    name,
    email: "",
    isGuest: name === "Sam",
  })),
};
