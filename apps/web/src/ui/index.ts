export * from "./index-primitives.ts";
export * from "./index-chat.ts";
export * from "./index-controls.ts";
export * from "./index-patterns.ts";
export * from "./keyboard-return.tsx";
export * from "./index-hooks.ts";
export * from "./index-lib.ts";

// Do not export animation primitives here so the main entry does not pull `motion` into the initial bundle.
// Consumers import `m`, `LazyMotion`, `motionDuration`, etc. from `./ui/motion/index.js`.
