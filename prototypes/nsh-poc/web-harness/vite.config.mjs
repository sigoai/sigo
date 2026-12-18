// PROTOTYPE (SIGO-1041): bundle the harness against the workspace's TipTap and Sigo schema.

const R = "/Users/leen/repos/github/sigoai/sigo/.worktrees/proto-sigo-1041-nsh-poc";
export default ({
  root: import.meta.dirname,
  base: "./",
  resolve: {
    alias: {
      "@sigo/collab/schema": R + "/packages/collab/src/schema.ts",
      "@tiptap/core": R + "/packages/collab/node_modules/@tiptap/core",
      "@tiptap/extensions": R + "/apps/web/node_modules/@tiptap/extensions",
    },
    dedupe: ["@tiptap/core", "@tiptap/pm"],
  },
  build: { outDir: R + "/prototypes/nsh-poc/target/web-harness", emptyOutDir: true },
});
