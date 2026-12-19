//! Adapts a paired `RelayDataChannel` into a `sigo_channel::carrier::CarrierParts`, plus a
//! pluggable `RelayCarrierOpener` port for S2 in-memory Noise NK testing.

use std::future::Future;
use std::pin::Pin;
use std::time::Duration;

use sigo_channel::carrier::{
    BoxFuture as ChannelBoxFuture, CarrierCloser, CarrierParts, CarrierReceiver, CarrierSender,
};
use sigo_channel::error::MuxError;
use sigo_service_client::ServiceOrigin;
use sigo_service_client::relay::{
    RELAY_V2_MAX_FRAME, RelayDataChannel, RelayDataCloser, RelayDataReceiver, RelayDataSender,
};

use crate::error::RelayInitiatorError;
use crate::noise::{DESKTOP_WORKBENCH_ORIGIN, classify_relay_service_error};

/// Heap-allocated `Send` future alias used by object-safe async ports.
pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

struct RelayCarrierSender {
    tx: RelayDataSender,
    closer: CarrierCloser,
}

impl CarrierSender for RelayCarrierSender {
    fn max_frame_size(&self) -> usize {
        RELAY_V2_MAX_FRAME
    }

    fn send<'a>(&'a mut self, frame: Vec<u8>) -> ChannelBoxFuture<'a, Result<(), MuxError>> {
        Box::pin(async move {
            if let Some(reason) = self.closer.closed_reason() {
                return Err(MuxError::SessionClosed(reason));
            }
            self.tx.send(frame).await.map_err(|err| {
                let msg = err.to_string();
                self.closer.close(msg.clone());
                MuxError::SessionClosed(msg)
            })
        })
    }
}

struct RelayCarrierReceiver {
    rx: RelayDataReceiver,
    closer: CarrierCloser,
}

impl CarrierReceiver for RelayCarrierReceiver {
    fn recv<'a>(&'a mut self) -> ChannelBoxFuture<'a, Result<Vec<u8>, MuxError>> {
        Box::pin(async move {
            if let Some(reason) = self.closer.closed_reason() {
                return Err(MuxError::SessionClosed(reason));
            }
            tokio::select! {
                maybe = self.rx.recv() => maybe.ok_or_else(|| {
                    MuxError::SessionClosed(
                        self.closer
                            .closed_reason()
                            .unwrap_or_else(|| "Relay data carrier closed.".to_owned()),
                    )
                }),
                reason = self.closer.closed() => Err(MuxError::SessionClosed(reason)),
            }
        })
    }
}

/// Adapts a paired Relay v2 WebSocket data channel into a `sigo_channel::carrier::CarrierParts`.
pub fn relay_data_channel_to_carrier(channel: RelayDataChannel) -> Result<CarrierParts, MuxError> {
    let (tx, rx, relay_closer): (RelayDataSender, RelayDataReceiver, RelayDataCloser) =
        channel.split();
    let closer = CarrierCloser::with_callback(move |reason| {
        relay_closer.close(reason);
    });
    CarrierParts::new(
        RELAY_V2_MAX_FRAME,
        Box::new(RelayCarrierSender {
            tx,
            closer: closer.clone(),
        }),
        Box::new(RelayCarrierReceiver {
            rx,
            closer: closer.clone(),
        }),
        closer,
    )
}

/// Port that opens a paired Relay v2 carrier for one Noise NK handshake attempt.
pub trait RelayCarrierOpener: Send + Sync {
    /// Opens a carrier paired with `target_environment_id` on `relay_origin`.
    fn open_carrier<'a>(
        &'a self,
        relay_origin: &'a ServiceOrigin,
        target_environment_id: &'a str,
        account_jwt: &'a str,
        origin_header: &'a str,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<CarrierParts, RelayInitiatorError>>;
}

/// Production [`RelayCarrierOpener`] connecting over Relay v2 WebSocket (`RelayDataChannel`).
#[derive(Debug, Default, Clone, Copy)]
pub struct WebsocketRelayCarrierOpener;

impl WebsocketRelayCarrierOpener {
    /// Default HTTP `Origin` header presented by desktop and daemon peer initiators.
    pub const DEFAULT_ORIGIN: &'static str = DESKTOP_WORKBENCH_ORIGIN;
}

impl RelayCarrierOpener for WebsocketRelayCarrierOpener {
    fn open_carrier<'a>(
        &'a self,
        relay_origin: &'a ServiceOrigin,
        target_environment_id: &'a str,
        account_jwt: &'a str,
        origin_header: &'a str,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<CarrierParts, RelayInitiatorError>> {
        Box::pin(async move {
            let mut data_ch = RelayDataChannel::connect_client(
                relay_origin,
                target_environment_id,
                account_jwt,
                origin_header,
            )
            .await
            .map_err(|err| classify_relay_service_error(&err))?;

            data_ch
                .wait_paired(Some(timeout))
                .await
                .map_err(|err| classify_relay_service_error(&err))?;

            relay_data_channel_to_carrier(data_ch)
                .map_err(|err| RelayInitiatorError::Failed(err.to_string()))
        })
    }
}
