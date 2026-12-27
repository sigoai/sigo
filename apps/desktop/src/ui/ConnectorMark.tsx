import { Image, type ImageAsset } from "nsh";

import cloudflareSvg from "./assets/brands/cloudflare.svg";
import githubSvg from "./assets/brands/github.svg";
import linearSvg from "./assets/brands/linear.svg";
import notionSvg from "./assets/brands/notion.svg";
import sentrySvg from "./assets/brands/sentry.svg";
import vercelSvg from "./assets/brands/vercel.svg";
import { getIconAsset } from "./icon-catalog.ts";

const MARKS: Readonly<Record<string, ImageAsset>> = {
  cloudflare: cloudflareSvg,
  github: githubSvg,
  linear: linearSvg,
  notion: notionSvg,
  sentry: sentrySvg,
  vercel: vercelSvg,
};

/**
 * A service that a Bot can use, in one color (`ConnectorMark.dc.html`). A server that was added by
 * URL, and a service without a mark here, gets the plug.
 */
export function ConnectorMark(props: {
  readonly mark: string | null | undefined;
  /** Its computer is offline. */
  readonly quiet?: boolean;
}) {
  return (
    <Image
      src={MARKS[props.mark ?? ""] ?? getIconAsset("plug")}
      class={`w-4 h-4 shrink-0 ${props.quiet ? "tint-fg-subtle" : "tint-fg"}`}
      accessible={false}
    />
  );
}
