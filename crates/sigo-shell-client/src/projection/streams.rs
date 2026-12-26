use super::{
    CancellationToken, ComputerOfflineState, EnvironmentId, ShellClientError,
    ShellEnvironmentStreamPort, ShellInboxStreamPort, WorkbenchProjection,
};

impl WorkbenchProjection {
    /// Consumes an environment directory stream port until clean completion, cancellation, or error.
    pub async fn ingest_directory_stream<P: ShellEnvironmentStreamPort>(
        &self,
        environment_id: &EnvironmentId,
        stream: &mut P,
        cancel: CancellationToken,
    ) -> Result<(), ShellClientError> {
        loop {
            let next = tokio::select! {
                () = cancel.cancelled() => {
                    stream.close();
                    return Ok(());
                }
                res = stream.next_event() => res?,
            };
            match next {
                Some(event) => self.apply_directory_event(environment_id, event),
                None => return Ok(()),
            }
        }
    }

    /// Consumes an Inbox stream port until clean completion or error. Dropping the future ends it.
    ///
    /// If the Secure channel is lost, the Computer is marked offline while preserving its last
    /// Inbox snapshot. A failed call says nothing about the Computer and leaves it online. The next stream that delivers an event ends that offline state:
    /// a reconnect on the same Environment client publishes no new Computer metadata.
    pub async fn ingest_inbox_stream<P: ShellInboxStreamPort>(
        &self,
        environment_id: &EnvironmentId,
        stream: &mut P,
    ) -> Result<(), ShellClientError> {
        loop {
            match stream.next_event().await {
                Ok(Some(event)) => {
                    self.apply_inbox_event(environment_id, event);
                }
                Ok(None) => return Ok(()),
                Err(err) => {
                    if err.as_call().is_some() {
                        return Err(ShellClientError::Environment(err));
                    }
                    if let Some(record) = self.lock_state().computers.get_mut(environment_id) {
                        record.mark_offline(ComputerOfflineState {
                            status_message: err.to_string(),
                            last_seen_at_ms: None,
                        });
                    }
                    self.recompute_all();
                    return Err(ShellClientError::Environment(err));
                }
            }
        }
    }
}
