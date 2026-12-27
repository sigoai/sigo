use std::sync::Arc;

use sigo_protocol::bots::v1::{
    EndLivePreviewRequest, EndLivePreviewResponse, LivePreviewService, OpenLivePreviewRequest,
    OpenLivePreviewResponse, RenewLivePreviewRequest, RenewLivePreviewResponse,
    WakeLivePreviewRequest, WakeLivePreviewResponse,
};
use sigo_rpc::{StatusCode, Trailer};
use sigo_types::error::codes;
use sigo_types::id::{AttemptId, BotId, DeviceId};

use sigo_access::{DaemonAuthorizer, WorkbenchCtx};
use sigo_types::BoxFuture;

use super::{IssuePreviewGrantInput, LivePreviewBroker, PreviewResult, PreviewSessionId};

/// Look up the preview of a result in the Runtime before granting it.
pub trait PreviewRuntime: Send + Sync + 'static {
    fn prepare<'a>(
        &'a self,
        bot: &'a BotId,
        attempt: &'a AttemptId,
        wake: bool,
    ) -> BoxFuture<'a, Result<PreviewResult, Trailer>>;
}

/// Generated service mounted under AUTH_POLICY_WORKBENCH (ADR-0081).
pub struct LivePreview {
    broker: LivePreviewBroker,
    runtime: Arc<dyn PreviewRuntime>,
}

impl LivePreview {
    pub fn new(broker: LivePreviewBroker, runtime: Arc<dyn PreviewRuntime>) -> Self {
        Self { broker, runtime }
    }
}

impl LivePreviewService<DaemonAuthorizer> for LivePreview {
    async fn open_live_preview(
        &self,
        caller: WorkbenchCtx,
        request: OpenLivePreviewRequest,
    ) -> Result<OpenLivePreviewResponse, Trailer> {
        let (bot_id, attempt_id) = parse_target(&request.bot_id, &request.attempt_id)?;
        execute_open_or_wake_preview(self, &caller, bot_id, attempt_id, request.wake).await
    }

    async fn wake_live_preview(
        &self,
        caller: WorkbenchCtx,
        request: WakeLivePreviewRequest,
    ) -> Result<WakeLivePreviewResponse, Trailer> {
        let (bot_id, attempt_id) = parse_target(&request.bot_id, &request.attempt_id)?;
        let open = execute_open_or_wake_preview(self, &caller, bot_id, attempt_id, true).await?;
        Ok(WakeLivePreviewResponse {
            ok: open.ok,
            reason: open.reason,
            note: open.note,
            attempt_id: open.attempt_id,
            title: open.title,
            state: open.state,
            grant_token: open.grant_token,
            redeem_path: open.redeem_path,
            preview_origin: open.preview_origin,
            expires_at: open.expires_at,
        })
    }

    async fn renew_live_preview(
        &self,
        caller: WorkbenchCtx,
        request: RenewLivePreviewRequest,
    ) -> Result<RenewLivePreviewResponse, Trailer> {
        let expires_at = match PreviewSessionId::parse(&request.session_id) {
            Some(id) => {
                self.broker
                    .proxy
                    .renew(&id, caller_device_id(&caller))
                    .await
            }
            None => None,
        };
        Ok(RenewLivePreviewResponse {
            renewed: expires_at.is_some(),
            expires_at: expires_at.unwrap_or_default(),
        })
    }

    fn end_live_preview(
        &self,
        caller: WorkbenchCtx,
        request: EndLivePreviewRequest,
    ) -> impl Future<Output = Result<EndLivePreviewResponse, Trailer>> + Send {
        if let Some(id) = PreviewSessionId::parse(&request.session_id) {
            self.broker.proxy.end(&id, caller_device_id(&caller));
        }
        std::future::ready(Ok(EndLivePreviewResponse {}))
    }
}

/// The Trusted device behind `caller`, or `None` for a caller on this computer.
fn caller_device_id(caller: &WorkbenchCtx) -> Option<&DeviceId> {
    caller.caller().relay_context().map(|ctx| &ctx.device_id)
}

fn parse_target(bot: &str, attempt: &str) -> Result<(BotId, AttemptId), Trailer> {
    let invalid = |_| {
        Trailer::error(
            StatusCode::InvalidArgument,
            codes::INVALID_REQUEST,
            "Invalid OpenLivePreviewRequest.",
        )
    };
    Ok((
        bot.trim().parse().map_err(invalid)?,
        attempt.trim().parse().map_err(invalid)?,
    ))
}

async fn execute_open_or_wake_preview(
    state: &LivePreview,
    caller: &WorkbenchCtx,
    bot_id: BotId,
    attempt_id: AttemptId,
    wake: bool,
) -> Result<OpenLivePreviewResponse, Trailer> {
    let prep = state.runtime.prepare(&bot_id, &attempt_id, wake).await?;

    if !prep.ok {
        return Ok(OpenLivePreviewResponse {
            reason: prep.reason.unwrap_or_else(|| "not_found".to_owned()),
            note: prep.note.unwrap_or_default(),
            ..Default::default()
        });
    }

    let target_url = prep.target_url.unwrap_or_default();
    let title = prep.title.unwrap_or_else(|| "Live preview".to_owned());
    let attempt_id = prep.attempt_id.unwrap_or(attempt_id).into_inner();

    // Only start the dedicated isolated loopback listener for Local callers (Remote Trusted devices
    // load via Relay's `/v1/environments/:id/preview/*` tunnel and never touch loopback).
    let device_id = caller_device_id(caller).cloned();
    if device_id.is_none() {
        let _ = state.broker.start_isolated_server().await;
    }

    let Some(grant) = state.broker.issue_grant(IssuePreviewGrantInput {
        target_url,
        device_id,
    }) else {
        return Ok(OpenLivePreviewResponse {
            reason: "invalid_target".to_owned(),
            note: "Preview target must be a local environment service.".to_owned(),
            ..Default::default()
        });
    };

    Ok(OpenLivePreviewResponse {
        ok: true,
        reason: String::new(),
        note: String::new(),
        attempt_id,
        title,
        state: "ready".to_owned(),
        grant_token: grant.grant_token.expose_secret().to_owned(),
        redeem_path: grant.redeem_path.expose_secret().to_owned(),
        preview_origin: grant.preview_origin.unwrap_or_default(),
        expires_at: grant.expires_at,
        terminal_core_id: prep
            .terminal_core_id
            .map_or_else(String::new, sigo_types::id::CoreId::into_inner),
        terminal_address: prep
            .terminal_address
            .map_or_else(String::new, sigo_types::id::TerminalId::into_inner),
    })
}
