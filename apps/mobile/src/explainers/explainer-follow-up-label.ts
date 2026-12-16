import type { FollowUpResponder } from "@sigo/explainers/contract";

export function responderLabel(responder: FollowUpResponder | undefined): string {
  return responder === "original-conversation" ? "Original conversation" : "New agent";
}
