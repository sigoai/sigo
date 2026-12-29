import { useQuery, type QueryClient, type UseQueryOptions } from "@tanstack/react-query";

import { readBotAttachment } from "../client.ts";
import type {
  BotAttachment,
  BotAttachmentData,
  BotPicture,
  ReadBotAttachmentRequest,
} from "../contract.ts";
import { botQueryKeys, type BotEnvironmentClient } from "./bot-query-options.ts";

type AttachmentForm = ReadBotAttachmentRequest["form"];

/** The conversation that an Attachment belongs to, and the computer that has its bytes. */
export interface AttachmentPlace {
  readonly target: Pick<BotEnvironmentClient, "environmentKey" | "rpc">;
  readonly botId: string;
  readonly conversationId: string;
}

// The bytes stay in memory only. A preview is small, and scrolling back must not read it again; an original can be
// 20 MiB.
const KEPT_FOR: Record<AttachmentForm, number> = { preview: 30 * 60_000, original: 5 * 60_000 };

/** An Attachment never changes, so what this device has read is never read again while it is kept. */
export function botAttachmentQueryOptions(
  { target, botId, conversationId }: AttachmentPlace,
  attachmentId: string,
  form: AttachmentForm,
): Pick<
  UseQueryOptions<BotAttachmentData>,
  "queryKey" | "queryFn" | "staleTime" | "gcTime" | "structuralSharing"
> & {
  readonly queryKey: readonly string[];
} {
  return {
    queryKey: [
      ...botQueryKeys.detail(target.environmentKey, botId),
      "attachment",
      conversationId,
      attachmentId,
      form,
    ],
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
  const { data, isError, isFetching, refetch } = useQuery({
    ...botAttachmentQueryOptions(place, picture.id, form),
    enabled: wanted && picture.bytes.state === "kept",
  });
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
