//! Consolidated integration test binary for `sigo-daemon` (reduces 14 link units to 1).

mod chat_question_on_screen;
mod explainer_sources;
mod hop_latency;
mod inbox_early_and_marks;
mod inbox_golden_vectors;
mod layout_service;
mod terminal_data_plane;
mod terminal_directory_service;
mod terminal_streams_handoff;
mod worktree_service;
