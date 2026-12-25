import { mergeConfig } from "vite";

import web from "./vite.config.ts";

// The build that release.yml deploys to https://staging.sigo.sh and https://sigo.sh, beside the test
// build (`pnpm build:test`), for tooling/tests/web-official-build.spec.ts.

export default mergeConfig(web, {
  environments: {
    client: { build: { outDir: "dist-official" } },
    ssr: { build: { outDir: "node_modules/.cache/start-ssr-official" } },
  },
});
