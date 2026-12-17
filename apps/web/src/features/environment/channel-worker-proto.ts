import { followUpAuthorizationPath, followUpResponderProbePath } from "@sigo/explainers/contract";
import type { ChannelManagerOptions } from "@sigo/relay/channel-client";
import { CHANNEL_PING_PATH } from "@sigo/relay/contract";
import { openProtoTerminalRecordsStream } from "@sigo/terminals/client";
import { TERMINAL_RECORDS_PATH } from "@sigo/terminals/contract";

/**
 * Protobuf handlers for the requests and raw streams that Web and Desktop renderers still name by path
 * (ADR-0072): Explainers requests and terminal records. SIGO-1004 removes them; subscriptions are typed topics in the channel worker host.
 */
export function createWebProtoChannelHandlers(): Pick<
  ChannelManagerOptions,
  "openProtoRequest" | "openProtoStream"
> {
  return {
    openProtoRequest(session, path, body, options) {
      if (path === CHANNEL_PING_PATH) return undefined;
      if (
        path === "/api/explainers/compare-sources" ||
        path === "/api/explainers/read-source-diff" ||
        path === followUpAuthorizationPath ||
        path === followUpResponderProbePath
      ) {
        return import("../explainers/source-comparison-proto.ts").then(
          ({ openSourceComparisonChannelRequest }) =>
            openSourceComparisonChannelRequest(session, path, body, options.signal),
        );
      }
      return (async () => {
        if (
          path === "/api/explainers/publication-consent" ||
          path === "/api/explainers/publication-consent/decide"
        ) {
          const { openPublicationConsentRequest } =
            await import("../explainers/explainer-publication-consent-proto.ts");
          return openPublicationConsentRequest(session, path, body, options.signal);
        }

        const encoder = new TextEncoder();
        return {
          head: { status: 404, headers: { "content-type": "application/json" } },
          body: {
            async *[Symbol.asyncIterator]() {
              yield encoder.encode(JSON.stringify({ error: "not_found" }));
            },
          },
        };
      })();
    },
    openProtoStream(session, path, options, signal) {
      if (path !== TERMINAL_RECORDS_PATH) return undefined;
      return Promise.resolve(openProtoTerminalRecordsStream(session, options, signal));
    },
  };
}
