//! Relay sessions enter the Host through the same authorized dispatcher as local calls.

use super::DaemonRouter;
use sigo_access::{RelayDeviceContext, SessionCaller};
use sigo_channel::session::{MuxSession, MuxStream};
use sigo_protocol::terminals::v1::InboxCursor;
use sigo_relay_host::{InboxResume, SessionDispatch};
use sigo_types::BoxFuture;
use std::sync::Arc;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

impl SessionDispatch for DaemonRouter {
    fn attach(&self, device: Arc<RelayDeviceContext>) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            if let Some(outbox) = &self.host().explainer_outbox {
                outbox.attach_session(&device).await;
            }
        })
    }

    fn subscribe_inbox(
        &self,
        session: &MuxSession,
        resume: Option<InboxResume>,
        tracker: &TaskTracker,
        token: CancellationToken,
    ) {
        let cursor = resume.map(|resume| InboxCursor {
            id: resume.id.into_inner(),
            seq: resume.seq.get(),
        });
        let _ = self
            .host()
            .inbox
            .spawn_early_subscribe_with_cursor(session, cursor, tracker, token, true, true);
    }

    fn dispatch(
        &self,
        stream: MuxStream,
        caller: SessionCaller,
        token: CancellationToken,
    ) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            self.dispatch_stream_with_token(stream, &caller, &token)
                .await;
        })
    }
}
