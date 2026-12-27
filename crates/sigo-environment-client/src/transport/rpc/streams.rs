//! Decode raw stream frames once. The input is erased at the transport seam so the same
//! decoder handles real mux responses and scripted test frames.

use super::{
    EnvironmentClientError, EnvironmentStreamEvent, InboxDisplayStreamEvent, InboxStreamEvent,
    InboxStreamPort, RpcResponseStreamPort, decode, map_activity, map_stream_event,
    map_stream_inbox_display_response, map_stream_inbox_response,
};
use sigo_environment_machine::HostActivity;
use sigo_protocol::environment::v1::{StreamEnvironmentResponse, WatchActivityResponse};
use sigo_protocol::terminals::v1::{StreamInboxDisplayResponse, StreamInboxResponse};
use sigo_types::BoxFuture;
use std::sync::Mutex;
use tokio_util::sync::CancellationToken;

/// Current Host activity followed by changes until the channel closes.
pub struct ActivityStream(pub(super) Box<dyn RpcResponseStreamPort>);

impl ActivityStream {
    pub async fn next(&mut self) -> Result<Option<HostActivity>, EnvironmentClientError> {
        while let Some(response) = self.0.recv().await? {
            if let Some(activity) =
                map_activity(decode::<WatchActivityResponse>(&response)?.activity)
            {
                return Ok(Some(activity));
            }
        }
        Ok(None)
    }
}

/// Updates of this computer that another device asks for. Dropping it cancels the watch.
pub struct UpdateRequestStream(pub(super) Box<dyn RpcResponseStreamPort>);

impl UpdateRequestStream {
    /// Returns `true` for one update to run, and `false` when the daemon ends the stream.
    pub async fn next(&mut self) -> Result<bool, EnvironmentClientError> {
        Ok(self.0.recv().await?.is_some())
    }
}

struct StreamCheckout<'a, S> {
    slot: &'a Mutex<Option<S>>,
    closed: &'a CancellationToken,
    stream: Option<S>,
}

impl<S> StreamCheckout<'_, S> {
    fn discard(&mut self) {
        let _ = self.stream.take();
    }
}

impl<S> Drop for StreamCheckout<'_, S> {
    fn drop(&mut self) {
        if let Some(stream) = self.stream.take()
            && !self.closed.is_cancelled()
            && let Ok(mut guard) = self.slot.lock()
        {
            *guard = Some(stream);
        }
    }
}

/// Resumable environment events. Closing interrupts a pending read.
pub struct EnvironmentStream {
    stream: Mutex<Option<Box<dyn RpcResponseStreamPort>>>,
    closed: CancellationToken,
}

impl EnvironmentStream {
    pub(super) fn new(stream: Box<dyn RpcResponseStreamPort>) -> Self {
        Self {
            stream: Mutex::new(Some(stream)),
            closed: CancellationToken::new(),
        }
    }
}

impl EnvironmentStream {
    pub async fn next_event(
        &self,
    ) -> Result<Option<EnvironmentStreamEvent>, EnvironmentClientError> {
        if self.closed.is_cancelled() {
            return Ok(None);
        }
        let taken = self.stream.lock().ok().and_then(|mut guard| guard.take());
        let Some(stream) = taken else {
            return Ok(None);
        };
        let mut checkout = StreamCheckout {
            slot: &self.stream,
            closed: &self.closed,
            stream: Some(stream),
        };
        loop {
            let Some(active) = checkout.stream.as_mut() else {
                return Ok(None);
            };
            tokio::select! {
                biased;
                () = self.closed.cancelled() => {
                    checkout.discard();
                    return Ok(None);
                }
                result = active.recv() => {
                    match result {
                        Ok(Some(resp)) => {
                            if let Some(event) = map_stream_event(decode::<StreamEnvironmentResponse>(&resp)?)? {
                                return Ok(Some(event));
                            }
                        }
                        Ok(None) => {
                            checkout.discard();
                            return Ok(None);
                        }
                        Err(err) => {
                            checkout.discard();
                            return Err(err);
                        }
                    }
                }
            }
        }
    }

    pub fn close(&self) {
        self.closed.cancel();
        if let Ok(mut guard) = self.stream.lock() {
            let _ = guard.take();
        }
    }
}

pub(super) struct InboxStream {
    pub(super) stream: Option<Box<dyn RpcResponseStreamPort>>,
}

/// Inbox snapshots and resume markers from the active channel.
pub struct InboxDisplayStream {
    pub(super) stream: Option<Box<dyn RpcResponseStreamPort>>,
}

impl InboxDisplayStream {
    pub async fn next_event(
        &mut self,
    ) -> Result<Option<InboxDisplayStreamEvent>, EnvironmentClientError> {
        let Some(stream) = self.stream.as_mut() else {
            return Ok(None);
        };
        loop {
            match stream.recv().await {
                Ok(Some(resp)) => {
                    if let Some(event) =
                        map_stream_inbox_display_response(decode::<StreamInboxDisplayResponse>(
                            &resp,
                        )?)?
                    {
                        return Ok(Some(event));
                    }
                }
                Ok(None) => {
                    self.stream = None;
                    return Ok(None);
                }
                Err(err) => {
                    self.stream = None;
                    return Err(err);
                }
            }
        }
    }

    pub fn close(&mut self) {
        self.stream = None;
    }
}

impl InboxStreamPort for InboxStream {
    fn next_event(
        &mut self,
    ) -> BoxFuture<'_, Result<Option<InboxStreamEvent>, EnvironmentClientError>> {
        Box::pin(async move {
            let Some(stream) = self.stream.as_mut() else {
                return Ok(None);
            };
            loop {
                match stream.recv().await {
                    Ok(Some(resp)) => {
                        if let Some(event) =
                            map_stream_inbox_response(decode::<StreamInboxResponse>(&resp)?)?
                        {
                            return Ok(Some(event));
                        }
                    }
                    Ok(None) => return Ok(None),
                    Err(err) => return Err(err),
                }
            }
        })
    }

    fn close(&mut self) {
        let _ = self.stream.take();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::time::Duration;

    struct Pending;
    impl RpcResponseStreamPort for Pending {
        fn recv(&mut self) -> BoxFuture<'_, Result<Option<Vec<u8>>, EnvironmentClientError>> {
            Box::pin(std::future::pending())
        }
        fn cancel(&self) {}
    }
    #[tokio::test]
    async fn close_immediately_interrupts_pending_next_event() {
        let stream = Arc::new(EnvironmentStream::new(Box::new(Pending)));

        let reader = Arc::clone(&stream);
        let handle = tokio::spawn(async move { reader.next_event().await });

        // Yield so `next_event` enters `recv_next().await` without holding any lock.
        tokio::task::yield_now().await;
        tokio::time::sleep(Duration::from_millis(10)).await;

        stream.close();

        let result = tokio::time::timeout(Duration::from_millis(200), handle)
            .await
            .expect("close must immediately interrupt pending next_event")
            .expect("reader task did not panic");
        assert!(matches!(result, Ok(None)));

        // Subsequent reads also return Ok(None) immediately.
        let after = stream.next_event().await;
        assert!(matches!(after, Ok(None)));
    }
}
