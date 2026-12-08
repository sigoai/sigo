import { createHash } from "node:crypto";
import { cwd, env } from "node:process";

// Static site for the component Gallery (SIGO-136): built with vite.gallery.config.ts and served via preview.
// Port is hashed from the checkout path so multiple worktrees running Playwright do not collide; override with SIGO_GALLERY_PORT.
function defaultPort() {
  const digest = createHash("sha256").update(cwd()).digest();
  return 41_000 + (digest.readUInt16BE(0) % 2000);
}

export const galleryPort = Number(env.SIGO_GALLERY_PORT ?? defaultPort());
export const galleryOrigin = `http://127.0.0.1:${galleryPort}`;

const vite = "pnpm --filter @sigo/web exec vite";

export const galleryServer = {
  command: `${vite} build --config vite.gallery.config.ts --logLevel warn && ${vite} preview --config vite.gallery.config.ts --host 127.0.0.1 --port ${galleryPort} --strictPort`,
  url: `${galleryOrigin}/gallery.html`,
  reuseExistingServer: false,
  timeout: 120_000,
};
