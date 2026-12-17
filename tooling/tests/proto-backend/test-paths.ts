// Path-style names that specs use for Local owner and device calls. No product client sends them;
// the proto-backend helpers answer each one with the typed RPC that the product uses.
export const WORKTREE_CATALOG_PATH = "/api/worktrees/catalog";
export const WORKTREE_ENTER_PATH = "/api/worktrees/enter";
export const AGENT_AVAILABILITY_PATH = "/api/layout/agent-availability";
export const AGENT_LIMITS_PATH = "/api/agents/limits";
export const SCRATCH_SUMMON_PATH = "/api/scratch/summon";
export const SCRATCH_REMOVE_PATH = "/api/scratch/remove";
export const CORE_STATE_PATH = "/api/core";
export const CORE_SELECT_PATH = "/api/core/select";
export const CORE_LOG_PATH = "/api/core/log";
export const CORE_POWER_PATH = "/api/core/power";
export const HOST_DAEMON_STATUS_PATH = "/api/companion";
export const LOCAL_ENVIRONMENT_PATH = "/api/environment";
export const ACCOUNT_LINK_PATH = "/api/account/link";
export const ACCOUNT_LINK_STATUS_PATH = "/api/account/link/status";
export const FINISHED_TERMINAL_SCREEN_PATH = "/api/terminal/snapshot";
export const TERMINAL_SCREENSHOT_STAGE_PATH = "/api/terminal/stage-screenshot";
