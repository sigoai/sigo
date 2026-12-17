import { environmentTopic } from "@sigo/environment/client";
import { layoutsTopic } from "@sigo/layout/client";
import type { ChannelTopic } from "@sigo/relay/channel-client";
import { terminalPreviewsTopic } from "@sigo/terminals/client";

import {
  ENVIRONMENT_TOPIC,
  LAYOUTS_TOPIC,
  TERMINAL_PREVIEWS_TOPIC,
  type ValueTopicTarget,
} from "./channel-port.ts";

/** Subscription of one target. A `light` one stays open while only a warm Computer needs it. */
export function topicOf(target: ValueTopicTarget): {
  readonly definition: ChannelTopic<unknown>;
  readonly light: boolean;
} {
  switch (target.method) {
    case ENVIRONMENT_TOPIC:
      return { definition: environmentTopic, light: true };
    case LAYOUTS_TOPIC:
      return { definition: layoutsTopic(target.params.coreIds), light: true };
    case TERMINAL_PREVIEWS_TOPIC:
      return { definition: terminalPreviewsTopic(target.params), light: false };
  }
}
