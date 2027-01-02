// @generated from proto/sigo/rpc/v1/domain_codes.json by tooling/check/domain-codes.mjs.
// Do not edit by hand; run `node tooling/check/domain-codes.mjs --write`.

//! Canonical Sigo domain error codes (ADR-0081 section 5).

pub const ACCOUNT_MISMATCH: &str = "account_mismatch";
pub const AGENT_AVAILABILITY_UNKNOWN: &str = "agent_availability_unknown";
pub const AGENT_CHANGED: &str = "agent_changed";
pub const AGENT_GONE: &str = "agent_gone";
pub const APPROVAL_REQUIRED: &str = "approval_required";
pub const APPROVAL_UNAVAILABLE: &str = "approval_unavailable";
pub const ATTACHMENT_NO_ROOM: &str = "attachment_no_room";
pub const ATTACHMENT_NOT_FOUND: &str = "attachment_not_found";
pub const ATTACHMENT_NOT_KEPT: &str = "attachment_not_kept";
pub const ATTACHMENT_NOT_READABLE: &str = "attachment_not_readable";
pub const ATTACHMENT_NOT_SAVED: &str = "attachment_not_saved";
pub const ATTACHMENT_TOO_LARGE: &str = "attachment_too_large";
pub const ATTEMPT_REPORT_CLOSED: &str = "attempt_report_closed";
pub const ATTEMPT_REPORT_UNKNOWN: &str = "attempt_report_unknown";
pub const AUTH_FAILED: &str = "auth_failed";
pub const BOT_CONVERSATION_NOT_FOUND: &str = "bot_conversation_not_found";
pub const BOT_CONVERSATION_NOT_SIDE: &str = "bot_conversation_not_side";
pub const BOT_CONVERSATION_VERSION_MISMATCH: &str = "bot_conversation_version_mismatch";
pub const BOT_NOT_FOUND: &str = "bot_not_found";
pub const BOT_PAUSED: &str = "bot_paused";
pub const BOT_STOP_PENDING: &str = "bot_stop_pending";
pub const BOT_TURN_ACTIVE: &str = "bot_turn_active";
pub const CALLER_IDENTITY_UNAVAILABLE: &str = "caller_identity_unavailable";
pub const CANCELLED: &str = "cancelled";
pub const CARRIER_SERVICE_DENIED: &str = "carrier_service_denied";
pub const CHECKOUT_SKILL_READ_ONLY: &str = "checkout_skill_read_only";
pub const CLOUD_WAKE_FAILED: &str = "cloud_wake_failed";
pub const COMPUTER_LINK_REQUIRED: &str = "computer_link_required";
pub const COMPUTER_OFFLINE: &str = "computer_offline";
pub const COMPUTER_VERSION_UNKNOWN: &str = "computer_version_unknown";
pub const CONNECTION_NOT_FOUND: &str = "connection_not_found";
pub const CONTROL_CONFLICT: &str = "control_conflict";
pub const CONTROL_DENIED: &str = "control_denied";
pub const CORE_UNAVAILABLE: &str = "core_unavailable";
pub const DECISION_NOT_FOUND: &str = "decision_not_found";
pub const DECRYPTION_FAILED: &str = "decryption_failed";
pub const DELIVERY_UNAVAILABLE: &str = "delivery_unavailable";
pub const DEVICE_ONLY: &str = "device_only";
pub const DEVICE_REVOKED: &str = "device_revoked";
pub const DOCUMENT_CONFLICT: &str = "document_conflict";
pub const EXEC_FAILED: &str = "exec_failed";
pub const EXPLAINER_ACCOUNT_LINK_REQUIRED: &str = "explainer_account_link_required";
pub const EXPLAINER_FORBIDDEN: &str = "explainer_forbidden";
pub const EXPLAINER_NOT_FOUND: &str = "explainer_not_found";
pub const EXPLAINER_PUBLICATION_FAILED: &str = "explainer_publication_failed";
pub const EXPLAINER_REFERENCE_REQUIRED: &str = "explainer_reference_required";
pub const EXPLAINER_SERVICE_UNAVAILABLE: &str = "explainer_service_unavailable";
pub const EXPLAINER_VERSION_CONFLICT: &str = "explainer_version_conflict";
pub const FAILED: &str = "failed";
pub const HASH_MISMATCH: &str = "hash_mismatch";
pub const INSTANCE_LOCK_UNIDENTIFIED: &str = "instance_lock_unidentified";
pub const INTERNAL_ERROR: &str = "internal_error";
pub const INVALID_ARGUMENT: &str = "invalid_argument";
pub const INVALID_BRANCH: &str = "invalid_branch";
pub const INVALID_BUNDLE: &str = "invalid_bundle";
pub const INVALID_GRANT: &str = "invalid_grant";
pub const INVALID_INPUT: &str = "invalid_input";
pub const INVALID_OAUTH_STATE: &str = "invalid_oauth_state";
pub const INVALID_PATH: &str = "invalid_path";
pub const INVALID_REQUEST: &str = "invalid_request";
pub const INVALID_SCHEDULE: &str = "invalid_schedule";
pub const INVALID_SKILL: &str = "invalid_skill";
pub const INVALID_TICKET: &str = "invalid_ticket";
pub const INVALID_WORKTREE: &str = "invalid_worktree";
pub const LAYOUT_UNAVAILABLE: &str = "layout_unavailable";
pub const LIMIT_EXCEEDED: &str = "limit_exceeded";
pub const LINK_CHANGED: &str = "link_changed";
pub const LOCAL_STATE_FAILED: &str = "local_state_failed";
pub const MANIFEST_CHANGED_DURING_REVIEW: &str = "manifest_changed_during_review";
pub const MEMORY_CHANGED_AGAIN: &str = "memory_changed_again";
pub const MODEL_NOT_READY: &str = "model_not_ready";
pub const NOT_DIRECTORY: &str = "not_directory";
pub const NOT_FILE: &str = "not_file";
pub const NOT_FOUND: &str = "not_found";
pub const NOT_MCP_SERVER: &str = "not_mcp_server";
pub const NOT_STOPPED: &str = "not_stopped";
pub const OFFICIAL_SKILL_READ_ONLY: &str = "official_skill_read_only";
pub const OUTCOME_UNKNOWN: &str = "outcome_unknown";
pub const OUTSIDE_ROOT: &str = "outside_root";
pub const OWNER_ONLY: &str = "owner_only";
pub const PERMISSION_DENIED: &str = "permission_denied";
pub const PREVIEW_UNAVAILABLE: &str = "preview_unavailable";
pub const PROPOSAL_NOT_FOUND: &str = "proposal_not_found";
pub const PUSH_ORIGIN_INVALID: &str = "push_origin_invalid";
pub const PUSH_PROVIDER_UNAVAILABLE: &str = "push_provider_unavailable";
pub const RELEASE_ARCHIVE_INVALID: &str = "release_archive_invalid";
pub const RELEASE_DOWNGRADE_REJECTED: &str = "release_downgrade_rejected";
pub const RELEASE_KEY_INVALID: &str = "release_key_invalid";
pub const RELEASE_MANIFEST_EXPIRED: &str = "release_manifest_expired";
pub const RELEASE_MANIFEST_INVALID: &str = "release_manifest_invalid";
pub const RELEASE_SIGNATURE_INVALID: &str = "release_signature_invalid";
pub const RELEASE_TARGET_NOT_FOUND: &str = "release_target_not_found";
pub const RELEASE_VERSION_INVALID: &str = "release_version_invalid";
pub const REMOTE_MACHINE_UNSUPPORTED: &str = "remote_machine_unsupported";
pub const REMOTE_WRITE_DISABLED: &str = "remote_write_disabled";
pub const REQUEST_UNAVAILABLE: &str = "request_unavailable";
pub const ROOT_NOT_FOUND: &str = "root_not_found";
pub const ROUTINE_NOT_FOUND: &str = "routine_not_found";
pub const RUNTIME_UNAVAILABLE: &str = "runtime_unavailable";
pub const SENSITIVE_PREFETCH_DENIED: &str = "sensitive_prefetch_denied";
pub const SERVER_UNREACHABLE: &str = "server_unreachable";
pub const SERVICE_BLOCKED: &str = "service_blocked";
pub const SERVICE_CONFLICT: &str = "service_conflict";
pub const SERVICE_FORBIDDEN: &str = "service_forbidden";
pub const SERVICE_NOT_FOUND: &str = "service_not_found";
pub const SERVICE_RATE_LIMITED: &str = "service_rate_limited";
pub const SERVICE_REQUEST_INVALID: &str = "service_request_invalid";
pub const SERVICE_RESPONSE_INVALID: &str = "service_response_invalid";
pub const SERVICE_UNAUTHORIZED: &str = "service_unauthorized";
pub const SERVICE_UNAVAILABLE: &str = "service_unavailable";
pub const SESSION_ENDED: &str = "session_ended";
pub const SESSION_REQUIRED: &str = "session_required";
pub const SIGN_IN_FAILED: &str = "sign_in_failed";
pub const SIGN_IN_REQUIRED: &str = "sign_in_required";
pub const SKILL_NOT_FOUND: &str = "skill_not_found";
pub const SLUG_CONFLICT: &str = "slug_conflict";
pub const SOURCE_MANIFEST_INVALID: &str = "source_manifest_invalid";
pub const STORE_BUSY: &str = "store_busy";
pub const STORE_CLOSED: &str = "store_closed";
pub const STORE_CORRUPT: &str = "store_corrupt";
pub const STORE_MIGRATION_DRIFT: &str = "store_migration_drift";
pub const STORE_MIGRATION_FAILED: &str = "store_migration_failed";
pub const STORE_PERMISSIONS_INVALID: &str = "store_permissions_invalid";
pub const SYNC_CONTRACT_MISMATCH: &str = "sync_contract_mismatch";
pub const SYNC_PENDING: &str = "sync_pending";
pub const TASK_ALREADY_WORKED: &str = "task_already_worked";
pub const TASK_CLOSED: &str = "task_closed";
pub const TASK_NOT_FOUND: &str = "task_not_found";
pub const TERMINAL_NOT_FOUND: &str = "terminal_not_found";
pub const TERMINAL_UNAVAILABLE: &str = "terminal_unavailable";
pub const TIMEOUT: &str = "timeout";
pub const TOKEN_REQUIRED: &str = "token_required";
pub const TOO_MANY_ATTACHMENTS: &str = "too_many_attachments";
pub const UNAUTHENTICATED: &str = "unauthenticated";
pub const UNAVAILABLE: &str = "unavailable";
pub const UNCONFIRMED: &str = "unconfirmed";
pub const UNKNOWN_DEVICE: &str = "unknown_device";
pub const UNKNOWN_REQUEST: &str = "unknown_request";
pub const UNLINK_PENDING: &str = "unlink_pending";
pub const UNSUPPORTED: &str = "unsupported";
pub const UNSUPPORTED_INTENT: &str = "unsupported_intent";
pub const UPDATE_CLIENT: &str = "update_client";
pub const UPDATE_DAEMON: &str = "update_daemon";
pub const UPDATE_DOWNLOAD_FAILED: &str = "update_download_failed";
pub const UPDATE_FAILED: &str = "update_failed";
pub const UPDATE_NOT_CONFIGURED: &str = "update_not_configured";
pub const UPDATE_RELEASE_INVALID: &str = "update_release_invalid";
pub const UPDATE_ROLLED_BACK: &str = "update_rolled_back";
pub const UPDATE_UNAVAILABLE: &str = "update_unavailable";
pub const UPSTREAM_ERROR: &str = "upstream_error";
pub const USAGE: &str = "usage";
pub const VERSION_CONFLICT: &str = "version_conflict";
pub const WAIT_TIMEOUT: &str = "wait_timeout";
pub const WORKTREE_CATALOG_UNAVAILABLE: &str = "worktree_catalog_unavailable";
pub const WORKTREE_EXISTS: &str = "worktree_exists";
pub const WORKTREE_FAILED: &str = "worktree_failed";
pub const WORKTREE_OPEN_FAILED: &str = "worktree_open_failed";
pub const WORKTREE_SOURCE_CHANGED: &str = "worktree_source_changed";
pub const WORKTREE_SPAWN_FAILED: &str = "worktree_spawn_failed";
pub const WORKTREE_STATE_CHANGED: &str = "worktree_state_changed";

/// Every canonical domain error code in sorted order.
pub const ALL: &[&str] = &[
    ACCOUNT_MISMATCH,
    AGENT_AVAILABILITY_UNKNOWN,
    AGENT_CHANGED,
    AGENT_GONE,
    APPROVAL_REQUIRED,
    APPROVAL_UNAVAILABLE,
    ATTACHMENT_NO_ROOM,
    ATTACHMENT_NOT_FOUND,
    ATTACHMENT_NOT_KEPT,
    ATTACHMENT_NOT_READABLE,
    ATTACHMENT_NOT_SAVED,
    ATTACHMENT_TOO_LARGE,
    ATTEMPT_REPORT_CLOSED,
    ATTEMPT_REPORT_UNKNOWN,
    AUTH_FAILED,
    BOT_CONVERSATION_NOT_FOUND,
    BOT_CONVERSATION_NOT_SIDE,
    BOT_CONVERSATION_VERSION_MISMATCH,
    BOT_NOT_FOUND,
    BOT_PAUSED,
    BOT_STOP_PENDING,
    BOT_TURN_ACTIVE,
    CALLER_IDENTITY_UNAVAILABLE,
    CANCELLED,
    CARRIER_SERVICE_DENIED,
    CHECKOUT_SKILL_READ_ONLY,
    CLOUD_WAKE_FAILED,
    COMPUTER_LINK_REQUIRED,
    COMPUTER_OFFLINE,
    COMPUTER_VERSION_UNKNOWN,
    CONNECTION_NOT_FOUND,
    CONTROL_CONFLICT,
    CONTROL_DENIED,
    CORE_UNAVAILABLE,
    DECISION_NOT_FOUND,
    DECRYPTION_FAILED,
    DELIVERY_UNAVAILABLE,
    DEVICE_ONLY,
    DEVICE_REVOKED,
    DOCUMENT_CONFLICT,
    EXEC_FAILED,
    EXPLAINER_ACCOUNT_LINK_REQUIRED,
    EXPLAINER_FORBIDDEN,
    EXPLAINER_NOT_FOUND,
    EXPLAINER_PUBLICATION_FAILED,
    EXPLAINER_REFERENCE_REQUIRED,
    EXPLAINER_SERVICE_UNAVAILABLE,
    EXPLAINER_VERSION_CONFLICT,
    FAILED,
    HASH_MISMATCH,
    INSTANCE_LOCK_UNIDENTIFIED,
    INTERNAL_ERROR,
    INVALID_ARGUMENT,
    INVALID_BRANCH,
    INVALID_BUNDLE,
    INVALID_GRANT,
    INVALID_INPUT,
    INVALID_OAUTH_STATE,
    INVALID_PATH,
    INVALID_REQUEST,
    INVALID_SCHEDULE,
    INVALID_SKILL,
    INVALID_TICKET,
    INVALID_WORKTREE,
    LAYOUT_UNAVAILABLE,
    LIMIT_EXCEEDED,
    LINK_CHANGED,
    LOCAL_STATE_FAILED,
    MANIFEST_CHANGED_DURING_REVIEW,
    MEMORY_CHANGED_AGAIN,
    MODEL_NOT_READY,
    NOT_DIRECTORY,
    NOT_FILE,
    NOT_FOUND,
    NOT_MCP_SERVER,
    NOT_STOPPED,
    OFFICIAL_SKILL_READ_ONLY,
    OUTCOME_UNKNOWN,
    OUTSIDE_ROOT,
    OWNER_ONLY,
    PERMISSION_DENIED,
    PREVIEW_UNAVAILABLE,
    PROPOSAL_NOT_FOUND,
    PUSH_ORIGIN_INVALID,
    PUSH_PROVIDER_UNAVAILABLE,
    RELEASE_ARCHIVE_INVALID,
    RELEASE_DOWNGRADE_REJECTED,
    RELEASE_KEY_INVALID,
    RELEASE_MANIFEST_EXPIRED,
    RELEASE_MANIFEST_INVALID,
    RELEASE_SIGNATURE_INVALID,
    RELEASE_TARGET_NOT_FOUND,
    RELEASE_VERSION_INVALID,
    REMOTE_MACHINE_UNSUPPORTED,
    REMOTE_WRITE_DISABLED,
    REQUEST_UNAVAILABLE,
    ROOT_NOT_FOUND,
    ROUTINE_NOT_FOUND,
    RUNTIME_UNAVAILABLE,
    SENSITIVE_PREFETCH_DENIED,
    SERVER_UNREACHABLE,
    SERVICE_BLOCKED,
    SERVICE_CONFLICT,
    SERVICE_FORBIDDEN,
    SERVICE_NOT_FOUND,
    SERVICE_RATE_LIMITED,
    SERVICE_REQUEST_INVALID,
    SERVICE_RESPONSE_INVALID,
    SERVICE_UNAUTHORIZED,
    SERVICE_UNAVAILABLE,
    SESSION_ENDED,
    SESSION_REQUIRED,
    SIGN_IN_FAILED,
    SIGN_IN_REQUIRED,
    SKILL_NOT_FOUND,
    SLUG_CONFLICT,
    SOURCE_MANIFEST_INVALID,
    STORE_BUSY,
    STORE_CLOSED,
    STORE_CORRUPT,
    STORE_MIGRATION_DRIFT,
    STORE_MIGRATION_FAILED,
    STORE_PERMISSIONS_INVALID,
    SYNC_CONTRACT_MISMATCH,
    SYNC_PENDING,
    TASK_ALREADY_WORKED,
    TASK_CLOSED,
    TASK_NOT_FOUND,
    TERMINAL_NOT_FOUND,
    TERMINAL_UNAVAILABLE,
    TIMEOUT,
    TOKEN_REQUIRED,
    TOO_MANY_ATTACHMENTS,
    UNAUTHENTICATED,
    UNAVAILABLE,
    UNCONFIRMED,
    UNKNOWN_DEVICE,
    UNKNOWN_REQUEST,
    UNLINK_PENDING,
    UNSUPPORTED,
    UNSUPPORTED_INTENT,
    UPDATE_CLIENT,
    UPDATE_DAEMON,
    UPDATE_DOWNLOAD_FAILED,
    UPDATE_FAILED,
    UPDATE_NOT_CONFIGURED,
    UPDATE_RELEASE_INVALID,
    UPDATE_ROLLED_BACK,
    UPDATE_UNAVAILABLE,
    UPSTREAM_ERROR,
    USAGE,
    VERSION_CONFLICT,
    WAIT_TIMEOUT,
    WORKTREE_CATALOG_UNAVAILABLE,
    WORKTREE_EXISTS,
    WORKTREE_FAILED,
    WORKTREE_OPEN_FAILED,
    WORKTREE_SOURCE_CHANGED,
    WORKTREE_SPAWN_FAILED,
    WORKTREE_STATE_CHANGED,
];
