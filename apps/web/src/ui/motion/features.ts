/**
 * Motion feature bundle loaded solely via dynamic `import()` in `provider.tsx` as a separate chunk, excluded from initial load.
 *
 * Uses `domMax` (including layout / layoutId / drag) rather than `domAnimation`: feature registration is global,
 * and lazy-loaded bundle size does not affect initial load, so there is no need for a separate layout-animation tier.
 */
export { domMax as motionFeatures } from "motion/react";
