//! Adapts a paired `RelayDataChannel` into a `sigo_channel::carrier::CarrierParts`.

use sigo_channel::carrier::{
    BoxFuture, CarrierCloser, CarrierParts, CarrierReceiver, CarrierSender,
};
use sigo_channel::error::MuxError;
use sigo_service_client::relay::{
    RELAY_V2_MAX_FRAME, RelayDataChannel, RelayDataCloser, RelayDataReceiver, RelayDataSender,
};

struct RelayCarrierSender {
    tx: RelayDataSender,
    closer: CarrierCloser,
}

impl CarrierSender for RelayCarrierSender {
    fn max_frame_size(&self) -> usize {
        RELAY_V2_MAX_FRAME
    }

    fn send<'a>(&'a mut self, frame: Vec<u8>) -> BoxFuture<'a, Result<(), MuxError>> {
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
    fn recv<'a>(&'a mut self) -> BoxFuture<'a, Result<Vec<u8>, MuxError>> {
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

pub(crate) fn relay_data_channel_to_carrier(
    channel: RelayDataChannel,
) -> Result<CarrierParts, MuxError> {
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
