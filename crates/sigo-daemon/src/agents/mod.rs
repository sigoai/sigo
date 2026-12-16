//! Daemon agent projection, Inbox domain model (golden-vector verified), local agent cache,
//! Environment-side Inbox marks store + zero-poll marks loop, and `AgentService` / `InboxService`
//! RPC handlers (ADR-0014, ADR-0063, ADR-0072).

pub mod cache;
pub mod inbox;
pub mod inbox_service;
pub mod inbox_store;
pub mod projection;
