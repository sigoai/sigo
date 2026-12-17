//! Consolidated integration test binary for `sigo-daemon` (reduces 14 link units to 1).

mod cloud_host;
mod conversations_adapter;
mod conversations_agy;
mod conversations_agy_permissions;
mod conversations_agy_settings;
mod conversations_channel;
mod conversations_codex;
mod conversations_draft_guard;
mod conversations_screen_guard;
mod explainer_outbox;
mod explainer_sources;
mod inbox_early_and_marks;
mod inbox_golden_vectors;
mod layout_service;
mod loopback_gateway;
mod notifications_and_handoff;
mod relay_channel_and_reconnect;
mod terminal_data_plane;
mod terminal_directory_service;
mod terminal_streams_handoff;
mod worktree_service;
