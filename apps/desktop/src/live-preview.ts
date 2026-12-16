import { z } from "zod";

// Where an authenticated Live Preview window may load from (Decision 0050, ADR-0083). The renderer passes the
// redeem URL built from Host daemon's reply: its isolated loopback preview origin for this computer, or the
// Relay proxy for other computers. Electron-free for unit tests.

const livePreviewRequestSchema = z.object({
  title: z.string().trim().min(1).max(200),
  redeemUrl: z.url().max(2048),
});

const RELAY_REDEEM_PATH = /^\/v1\/environments\/[^/]+\/preview\/redeem$/;

export interface LivePreviewTarget {
  readonly title: string;
  readonly redeemUrl: string;
  /** Whether the preview window may navigate to a URL: same origin and below the preview path. */
  allows(url: string): boolean;
}

/** Validates an untrusted open request; throws when the URL is not a preview redeem endpoint. */
export async function livePreviewTarget(
  raw: unknown,
  relay: () => Promise<URL | undefined>,
): Promise<LivePreviewTarget> {
  const { title, redeemUrl } = livePreviewRequestSchema.parse(raw);
  const target = new URL(redeemUrl);
  const isolated =
    target.protocol === "http:" &&
    target.hostname === "127.0.0.1" &&
    target.pathname === "/preview/redeem";
  // Proxied previews are only redeemed on the Relay origin from Service discovery (ADR-0040), never another host.
  const proxied =
    !isolated &&
    RELAY_REDEEM_PATH.test(target.pathname) &&
    target.origin === (await relay())?.origin;
  if (!isolated && !proxied) throw new Error("Invalid Live Preview redeem URL.");
  const prefix = target.pathname.replace(/redeem$/, "");
  return {
    title,
    redeemUrl: target.href,
    allows(url) {
      const next = URL.parse(url);
      return next?.origin === target.origin && next.pathname.startsWith(prefix);
    },
  };
}
