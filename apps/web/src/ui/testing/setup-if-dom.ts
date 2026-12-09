// Pure logic tests opt into Node. Component tests still get the full jsdom setup.
if (typeof document !== "undefined") {
  await import("./setup.ts");
}

// oxlint-disable-next-line unicorn/require-module-specifiers -- TypeScript needs a module marker for top-level await.
export {};
