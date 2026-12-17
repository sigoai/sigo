import type { ChannelRead } from "@sigo/relay/channel-client";
import type { Session } from "@sigo/secure-channel";
import { inboxResumeRequestSchema } from "@sigo/terminals/contract";
import {
  ProtoInboxCoreUnavailableError,
  ProtoInboxInvalidRequestError,
  ProtoInboxUnauthorizedError,
  streamProtoInboxEvents,
} from "@sigo/terminals/proto-inbox";

const encoder = new TextEncoder();

function refuse(status: number, error: string): ChannelRead {
  const bytes = encoder.encode(JSON.stringify({ error }));
  return {
    head: { status, headers: { "content-type": "application/json" } },
    body: {
      async *[Symbol.asyncIterator]() {
        yield bytes;
      },
    },
  };
}

/** Serve `/api/inbox/stream` as NDJSON Inbox events backed by `InboxService/StreamInbox`. */
export async function openInboxStreamChannelRead(
  session: Session,
  body: unknown,
  signal?: AbortSignal,
): Promise<ChannelRead> {
  const parsed = inboxResumeRequestSchema.safeParse(body ?? {});
  if (!parsed.success) return refuse(400, "invalid_request");
  const { resume } = parsed.data;
  const controller = new AbortController();
  const active = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const events = streamProtoInboxEvents(session, active, {
    enableResume: resume !== undefined,
    ...(resume?.cursor && { resumeCursor: resume.cursor }),
  });

  // Read one event before answering so a refusal keeps its HTTP-equivalent status.
  let first: Awaited<ReturnType<typeof events.next>>;
  try {
    first = await events.next();
  } catch (error) {
    if (error instanceof ProtoInboxCoreUnavailableError) return refuse(503, "core_unavailable");
    if (error instanceof ProtoInboxUnauthorizedError) return refuse(401, "session_required");
    if (error instanceof ProtoInboxInvalidRequestError) return refuse(400, "invalid_request");
    throw error;
  }
  if (first.done) return refuse(503, "core_unavailable");
  const initial = first.value;

  return {
    head: { status: 200, headers: { "content-type": "application/x-ndjson" } },
    body: {
      async *[Symbol.asyncIterator]() {
        try {
          yield encoder.encode(`${JSON.stringify(initial)}\n`);
          for await (const event of events) yield encoder.encode(`${JSON.stringify(event)}\n`);
        } finally {
          controller.abort();
        }
      },
    },
  };
}
