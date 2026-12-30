import {
  skipToken,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseQueryOptions,
} from "@tanstack/react-query";
import { useEffect } from "react";

import { readBotAttachment, removeBotAttachment } from "../client.ts";
import type {
  BotAttachment,
  BotAttachmentData,
  BotPicture,
  ReadBotAttachmentRequest,
} from "../contract.ts";
import { botMutationPolicy, type BotActionTarget } from "./bot-actions.ts";
import { botQueryKeys } from "./bot-query-options.ts";

type AttachmentForm = ReadBotAttachmentRequest["form"];

/** The conversation that an Attachment belongs to, and the computer that has its bytes. */
export interface AttachmentPlace {
  readonly target: Pick<BotActionTarget, "environmentKey" | "rpc" | "mutationSignal">;
  readonly botId: string;
  readonly conversationId: string;
}

// The bytes stay in memory only. A preview is small, and scrolling back must not read it again; an original can be
// 20 MiB.
const KEPT_FOR: Record<AttachmentForm, number> = { preview: 30 * 60_000, original: 5 * 60_000 };

/** Everything that this device has read of one Attachment. */
function attachmentKey(environmentKey: string, botId: string, conversationId: string, id: string) {
  return [...botQueryKeys.detail(environmentKey, botId), "attachment", conversationId, id] as const;
}

/** An Attachment never changes, so what this device has read is never read again while it is kept. */
export function botAttachmentQueryOptions(
  place: AttachmentPlace,
  attachmentId: string,
  form: AttachmentForm,
): Pick<
  UseQueryOptions<BotAttachmentData>,
  "queryKey" | "queryFn" | "staleTime" | "gcTime" | "structuralSharing"
> & {
  readonly queryKey: readonly string[];
} {
  const { target, botId, conversationId } = place;
  return {
    queryKey: [...attachmentKey(target.environmentKey, botId, conversationId, attachmentId), form],
    staleTime: "static",
    gcTime: KEPT_FOR[form],
    structuralSharing: false,
    queryFn: ({ signal }) =>
      readBotAttachment(target.rpc, { botId, conversationId, attachmentId, form }, signal),
  };
}

export interface ShownPicture {
  /** Also while the computer is offline, when this device has read it before. */
  readonly data: BotAttachmentData | undefined;
  readonly failed: boolean;
  readonly retry: () => void;
}

/** The bytes of a picture to draw. They are read when `wanted`, such as when its place comes near the screen. */
export function useBotPicture(
  place: AttachmentPlace,
  picture: BotPicture,
  form: AttachmentForm,
  wanted: boolean,
): ShownPicture {
  const queries = useQueryClient();
  const { data, isError, isFetching, refetch } = useQuery({
    ...botAttachmentQueryOptions(place, picture.id, form),
    enabled: wanted && picture.bytes.state === "kept",
  });
  // Removed on any device, it goes from the memory of this one too.
  const removed = picture.bytes.state === "removed";
  const { botId, conversationId } = place;
  const { environmentKey } = place.target;
  useEffect(() => {
    if (!removed) return;
    const queryKey = attachmentKey(environmentKey, botId, conversationId, picture.id);
    queries.removeQueries({ queryKey });
  }, [removed, environmentKey, botId, conversationId, picture.id, queries]);
  if (removed) return { data: undefined, failed: false, retry: () => undefined };
  return { data, failed: isError && !isFetching, retry: () => void refetch() };
}

/** The original, to save it. It is not read again when the picture is already open. */
export function readBotAttachmentOnce(
  queries: QueryClient,
  place: AttachmentPlace,
  attachmentId: BotAttachment["id"],
): Promise<BotAttachmentData> {
  return queries.fetchQuery(botAttachmentQueryOptions(place, attachmentId, "original"));
}

export interface RemoveAttachment {
  readonly pending: boolean;
  readonly failed: boolean;
  readonly remove: () => void;
}

/** Kept beside the bytes, which go from the memory of this device with the Attachment. */
export function copiesLeftKey(
  { target, botId, conversationId }: AttachmentPlace,
  id: string,
): readonly string[] {
  const bot = botQueryKeys.detail(target.environmentKey, botId);
  return [...bot, "attachment-copies", conversationId, id];
}

/** The CLIs that may keep a copy of what this device removed. It is known until the conversation is left for a while. */
export function useCopiesLeft(place: AttachmentPlace, attachmentId: string): readonly string[] {
  const { data } = useQuery<readonly string[]>({
    queryKey: copiesLeftKey(place, attachmentId),
    queryFn: skipToken,
  });
  return data ?? [];
}

/** Deletes the bytes on the computer for good. The message then comes again, without them. */
export function useRemoveBotAttachment(
  place: AttachmentPlace,
  attachmentId: string,
  onRemoved: () => void,
): RemoveAttachment {
  const { target, botId, conversationId } = place;
  const queries = useQueryClient();
  const { isPending, isError, mutate } = useMutation({
    ...botMutationPolicy,
    mutationFn: () =>
      removeBotAttachment(
        target.rpc,
        { botId, conversationId, attachmentId },
        target.mutationSignal?.(25_000),
      ),
    onSuccess({ copiesMayRemainIn }) {
      queries.setQueryData(copiesLeftKey(place, attachmentId), copiesMayRemainIn);
      onRemoved();
      // The event stream brings the Main conversation. The others are read.
      const bot = botQueryKeys.detail(target.environmentKey, botId);
      void queries.invalidateQueries({
        queryKey: [...bot, "outside", "transcript", conversationId],
      });
      void queries.invalidateQueries({
        queryKey: botQueryKeys.conversation(target.environmentKey, botId, conversationId),
      });
    },
  });
  return { pending: isPending, failed: isError, remove: () => mutate() };
}
