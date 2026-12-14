// Build-time variables (read from the environment during `vite build` and embedded into output). All optional: the same build can still connect to any Service via `?service=`.
interface ImportMetaEnv {
  /** Origin of the official Service; when set, the sign-in page shows "Server · Official" and offers "Switch back to official". */
  readonly VITE_SIGO_OFFICIAL_SERVICE?: string;
  /** Official Service assets resolve the API from the staging or production Web origin. */
  readonly VITE_SIGO_OFFICIAL_RELEASE?: string;
  /** Set by the `pnpm dev` dev server (SIGO-161): instance name (worktree name), branch, and local environment id; read in dev mode only. */
  readonly VITE_SIGO_DEV_INSTANCE?: string;
  readonly VITE_SIGO_DEV_BRANCH?: string;
  readonly VITE_SIGO_DEV_LOCAL_ENVIRONMENT?: string;
  /** Set to "1" by `pnpm build:test`: exposes acceptance test hooks (such as `window.sigoTerminalScreen.screenText`) only in test builds; unset in production builds. */
  readonly VITE_SIGO_TEST_HOOKS?: string;
  /** Release gate for pinning File panes into shared `herdr-app` LayoutSnapshot (ADR-0039, SIGO-432): defaults off in production until upstream `herdr-app` schema lands; set `"1"` to enable or `"0"` to force off. */
  readonly VITE_SIGO_ENABLE_FILE_PANES?: string;
  /** Build-time daemon protocol switch (ADR-0072, SIGO-823): `"orpc"` (default) or `"proto"`. */
  readonly VITE_SIGO_DAEMON_PROTOCOL?: string;
}
