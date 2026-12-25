import type { ChatSnapshot } from "@sigo/conversations/client";
import type { ChatAnswered, ChatRequest } from "@sigo/daemon-protocol";
import { useEffect, useState } from "react";

/** How long a card says that somebody else answered (rule A13). */
const ANSWERED_MS = 2_500;

/**
 * The request on the card: the open one, until this device has answered it. When somebody else answers it first,
 * `answered` says so for a moment.
 */
export function useShownRequest({ state, answeredHere }: ChatSnapshot): {
  readonly request: ChatRequest | undefined;
  readonly answered: ChatAnswered | undefined;
} {
  const phase = state?.status.phase;
  const open = phase?.case === "asking" ? phase.value.request : undefined;
  const request = open?.id === answeredHere ? undefined : open;
  const [shown, setShown] = useState<string>();
  if (request && request.id !== shown) setShown(request.id);
  const last = state?.status.answered;
  const answered =
    !request && last && last.requestId === shown && last.requestId !== answeredHere
      ? last
      : undefined;
  const settled = answered?.requestId;
  useEffect(() => {
    if (!settled) return;
    const timer = setTimeout(() => setShown(undefined), ANSWERED_MS);
    return () => clearTimeout(timer);
  }, [settled]);
  return { request, answered };
}
