import { fileURLToPath } from "node:url";

import { Miniflare } from "miniflare";

import { waitForWorkerOrigin } from "../../apps/server/test/service.ts";
import { webAssetConfig } from "./web-assets-config.ts";

/** Serves a Web build. With `https` it has a certificate of its own, which the browser must be told to accept. */
export function startAccountWebHost({ build = "dist", https = false } = {}) {
  const host = new Miniflare({
    modules: true,
    script: "export default { fetch(request, env) { return env.ASSETS.fetch(request); } };",
    assets: {
      directory: fileURLToPath(new URL(`../../apps/web/${build}`, import.meta.url)),
      binding: "ASSETS",
      assetConfig: webAssetConfig(),
    },
    host: "127.0.0.1",
    https,
  });
  const lifetime = new AbortController();
  return {
    ready: waitForWorkerOrigin(
      host,
      AbortSignal.any([lifetime.signal, AbortSignal.timeout(30_000)]),
    ),
    dispose() {
      lifetime.abort();
      return host.dispose();
    },
  };
}
