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
export const followUpAuthorizationPath = "/api/explainers/authorize-follow-up";
export const followUpResponderProbePath = "/api/explainers/probe-follow-up-responder";

export const SKILL_API_PATHS = {
  list: "/api/skills/list",
  get: "/api/skills/get",
  save: "/api/skills/save",
  delete: "/api/skills/delete",
  toggle: "/api/skills/toggle",
  forkOfficial: "/api/skills/fork-official",
  importSkill: "/api/skills/import",
  exportSkill: "/api/skills/export",
  previewRevocation: "/api/skills/revocation/preview",
  executeRevocation: "/api/skills/revocation/execute",
  listVersions: "/api/skills/versions",
  discoverCheckout: "/api/skills/checkout/discover",
  catalog: "/api/skills/catalog",
} as const;

export const BOT_API_PATHS = {
  list: "/api/bots",
  create: "/api/bots/create",
  get: "/api/bots/get",
  message: "/api/bots/message",
  stop: "/api/bots/stop",
  stream: "/api/bots/stream",
  markRead: "/api/bots/mark-read",
  update: "/api/bots/update",
  getDocument: "/api/bots/documents/get",
  saveDocument: "/api/bots/documents/save",
  delete: "/api/bots/delete",
  listTasks: "/api/bots/tasks",
  createTask: "/api/bots/tasks/create",
  updateTask: "/api/bots/tasks/update",
  answerDecision: "/api/bots/decisions/answer",
  replyDecision: "/api/bots/decisions/reply",
  correctDelegated: "/api/bots/delegated/correct",
  updatePolicy: "/api/bots/policy/update",
  inbox: "/api/bots/inbox",
  submitDelivery: "/api/bots/delivery/submit",
  listProofs: "/api/bots/proofs",
  getProofDiff: "/api/bots/proofs/diff",
  openPreview: "/api/bots/preview/open",
  wakePreview: "/api/bots/preview/wake",
  snapshotKey: "/api/bots/snapshot-key",
  publishSnapshots: "/api/bots/snapshots/publish",
  exportMigration: "/api/bots/migration/export",
  importMigration: "/api/bots/migration/import",
} as const;

export const NOTIFICATIONS_PATHS = {
  pushRegister: "/api/push/register",
  inboxOpen: "/api/inbox/open",
  handoffFocus: "/api/handoff/focus",
  handoffPresence: "/api/handoff/presence",
} as const;

export const DEVICE_ACCESS_PATHS = {
  grant: "/api/grant",
  ticket: "/api/ticket",
  approval: "/api/approval",
  policy: "/api/policy",
  approve: "/api/approvals/approve",
  deny: "/api/approvals/deny",
  devices: "/api/devices",
  confirm: "/api/devices/confirm",
  revoke: "/api/devices/revoke",
  logout: "/api/logout",
} as const;

export const OWNER_ACCESS_PATHS = {
  devices: "/api/access/devices",
  confirm: "/api/access/devices/confirm",
  revoke: "/api/access/devices/revoke",
  restore: "/api/access/devices/restore",
  approve: "/api/access/approvals/approve",
  deny: "/api/access/approvals/deny",
  policy: "/api/access/policy",
  issueTicket: "/api/access/tickets/issue",
  ticketStatus: "/api/access/tickets/status",
  cancelTicket: "/api/access/tickets/cancel",
} as const;

export const INBOX_DISPLAY_SUBSCRIPTION_PATH = "/api/channel/topics/inbox-display";
