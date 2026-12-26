use super::DegradedCode;

/// Stable snake_case diagnostic code string for `DegradedCode`.
pub fn degraded_code_str(code: i32) -> &'static str {
    match DegradedCode::try_from(code) {
        Ok(DegradedCode::CoreUnavailable) => "core_unavailable",
        Ok(DegradedCode::RelayDisconnected) => "relay_disconnected",
        Ok(DegradedCode::CredentialUnavailable) => "credential_unavailable",
        Ok(DegradedCode::StoreDegraded) => "store_degraded",
        Ok(DegradedCode::WatcherDegraded) => "watcher_degraded",
        Ok(DegradedCode::RuntimeUnavailable) => "runtime_unavailable",
        _ => "degraded",
    }
}
