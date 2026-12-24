import { queryKeys } from "@sigo/state/react";
import type {
  InboxPermissionPrompt,
  InboxRequest,
  QuickReplyInput,
  StaleRequest,
  TerminalReference,
} from "@sigo/terminals/contract";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { previewInboxRequest, replyInboxRequest } from "../environment-api.ts";
import { InboxConnectionChanged } from "../environment/connection.ts";
import { relayConnectionFor } from "../environment/relay.ts";
import { screenQuestion } from "./card-reply.ts";

/** Quick reply over Relay takes three round trips (verify, send, re-read); after paste, core waits ~5s to see if this turn starts. */
const REPLY_TIMEOUT_MS = 25_000;

export type QuickReplyView =
  | { kind: "loading" }
  | { kind: "current"; tail: string[]; permission?: InboxPermissionPrompt | undefined }
  | { kind: "stale"; stale: StaleRequest }
  | { kind: "failed" };

/**
 * Quick reply for a request: preview to verify and read the tail lines first; after sending, re-read
 * if the agent is still waiting, or call `onAnswered` once done. Redirects to the stale view if any
 * step finds a stale request, and does not auto-retry when the send outcome is unknown.
 */
export function useQuickReply(
  service: URL,
  reference: TerminalReference,
  request: InboxRequest,
  onAnswered: () => void,
  online: boolean,
  connectionToken: () => symbol | undefined,
) {
  const connection = relayConnectionFor(service, reference.environmentId);
  const preview = useQuery({
    queryKey: queryKeys.environment(connection.id, "inbox-preview", request),
    queryFn: ({ signal }) => previewInboxRequest(connection, request, signal),
    enabled: online,
    retry: false,
    gcTime: 0,
  });
  const [stale, setStale] = useState<StaleRequest>();
  const [notSent, setNotSent] = useState(false);
  const [askedAgain, setAskedAgain] = useState(false);
  const send = useMutation({
    networkMode: "always",
    retry: false,
    mutationFn: async ({
      input,
      question,
      token,
    }: {
      input: QuickReplyInput;
      question: string | undefined;
      token: symbol;
    }) => {
      try {
        return await replyInboxRequest(
          connection,
          request,
          input,
          AbortSignal.timeout(REPLY_TIMEOUT_MS),
          () => connectionToken() === token,
          question,
        );
      } catch (error) {
        if (error instanceof InboxConnectionChanged) return;
        throw error;
      }
    },
    onSuccess: (result, { token }) => {
      if (!result) {
        setNotSent(true);
        return;
      }
      if (result.status === "superseded") {
        // Another question can wait within the same request: check again, which shows it or that nothing waits.
        setAskedAgain(true);
        void preview.refetch();
      } else if (result.status !== "sent") setStale(result);
      else if (result.agent?.state === "needs_you") {
        if (connectionToken() === token) void preview.refetch();
      } else onAnswered();
    },
  });

  let view: QuickReplyView = { kind: "loading" };
  if (stale) view = { kind: "stale", stale };
  else if (preview.data?.status === "current") {
    view = {
      kind: "current",
      tail: preview.data.tail,
      ...(preview.data.permission && { permission: preview.data.permission }),
    };
  } else if (preview.data) view = { kind: "stale", stale: preview.data };
  else if (preview.isError) view = { kind: "failed" };
  return {
    view,
    sending: send.isPending,
    /** Last send did not get a receipt: delivery is uncertain. */
    unconfirmed: send.isError,
    /** The connection was gone before the last reply could leave: nothing was sent. */
    notSent,
    /** The agent asked something else before the last reply arrived: nothing was sent. */
    askedAgain,
    reload: () => void preview.refetch(),
    /** Replying takes control implicitly on this device without a confirmation prompt. */
    reply: (input: QuickReplyInput, onSent?: () => void) => {
      const token = connectionToken();
      if (send.isPending) return;
      setNotSent(!token);
      setAskedAgain(false);
      if (!token) return;
      send.mutate(
        {
          input,
          question: view.kind === "current" ? screenQuestion(view.permission) : undefined,
          token,
        },
        {
          onSuccess: (result) => {
            if (result) onSent?.();
          },
        },
      );
    },
  };
}
