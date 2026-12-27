use super::{
    CliError, DeviceCode, DeviceTokenPoll, Duration, ErrorCode, Instant, OutputWriter,
    SecretString, ServiceClient, ServiceOrigin, format_user_code, release_session_best_effort,
};

pub(super) enum DeviceSessionOutcome<T> {
    Completed(T),
    Denied,
    Expired,
}

fn show_device_code(output: &mut OutputWriter<'_>, code: &DeviceCode, action: &str) {
    // Whole minutes, rounding half up.
    let mins = (code.expires_in.saturating_add(30) / 60).max(1);
    output.progress(&format!(
        "Open the URL below on your phone or browser and confirm Device code {}{action}:\n{}\nWaiting for confirmation... (expires in {mins} min)",
        format_user_code(&code.user_code),
        code.verification_uri_complete
    ));
}

/// Runs RFC 8628 device authorization polling (`request_device_code` -> `poll_device_token`),
/// runs `operation(bearer)`, and always signs out the temporary session afterwards.
pub(super) async fn with_device_session<T, F, Fut>(
    service: &ServiceOrigin,
    action_label: &str,
    output: &mut OutputWriter<'_>,
    operation: F,
) -> Result<DeviceSessionOutcome<T>, CliError>
where
    F: FnOnce(SecretString) -> Fut,
    Fut: Future<Output = Result<T, CliError>>,
{
    let client = ServiceClient::new(service.clone()).map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "Could not contact the Service for Device code sign-in.",
            "sigo computer link",
        )
    })?;
    let code = client.request_device_code().await.map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "Could not request a Device code. Check that the Service is reachable.",
            "sigo computer link",
        )
    })?;
    show_device_code(output, &code, action_label);

    let mut interval_ms = code.interval.saturating_mul(1000).max(500);
    let mut retry_after_ms: u64 = 0;
    let deadline = Instant::now() + Duration::from_secs(code.expires_in);

    let bearer = loop {
        let wait_ms = interval_ms.max(retry_after_ms);
        retry_after_ms = 0;
        let now = Instant::now();
        if now + Duration::from_millis(wait_ms) >= deadline {
            return Ok(DeviceSessionOutcome::Expired);
        }
        tokio::time::sleep(Duration::from_millis(wait_ms)).await;

        match client
            .poll_device_token(code.device_code.expose_secret())
            .await
        {
            Ok(DeviceTokenPoll::Token(token)) => break token,
            Ok(DeviceTokenPoll::AuthorizationPending) => {}
            Ok(DeviceTokenPoll::SlowDown) => {
                interval_ms = interval_ms.saturating_add(5_000);
            }
            Ok(DeviceTokenPoll::RateLimited {
                retry_after_ms: requested,
            }) => {
                if let Some(ms) = requested {
                    retry_after_ms = ms;
                } else {
                    interval_ms = interval_ms.saturating_add(5_000);
                }
            }
            Ok(DeviceTokenPoll::AccessDenied) => return Ok(DeviceSessionOutcome::Denied),
            Ok(DeviceTokenPoll::ExpiredToken) => return Ok(DeviceSessionOutcome::Expired),
            Err(_) => {
                return Err(CliError::new(
                    ErrorCode::Failed,
                    "Device login failed. Check that the Service is reachable.",
                    "sigo computer link",
                ));
            }
        }
    };

    let result = operation(bearer.clone()).await;
    release_session_best_effort(service, bearer.expose_secret()).await;
    result.map(DeviceSessionOutcome::Completed)
}
