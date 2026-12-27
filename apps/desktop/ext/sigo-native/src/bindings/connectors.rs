pub(crate) mod snapshot;

use super::environment_call;
use crate::ShellError;
use crate::binding_id::JsId;
use nsh_core::prelude::module;
use sigo_types::id::ConnectionId;
use snapshot::{ConnectorsVm, DisconnectConnectorVm};

/// The sign-ins of a computer for Settings > Connectors (SIGO-1364). A sign-in token never reaches
/// the client, so nothing here is secret.
#[module]
pub struct SigoConnectors;

#[module]
impl SigoConnectors {
    /// Reads every sign-in of a computer and the Bots that use it.
    pub async fn list(computer: String) -> Result<ConnectorsVm, ShellError> {
        environment_call(
            &computer,
            |client| async move { client.list_connectors().await },
        )
        .await
    }

    /// Ends a sign-in for every Bot. The answer says what is left to do at the service.
    pub async fn disconnect(
        computer: String,
        connection_id: JsId<ConnectionId>,
    ) -> Result<DisconnectConnectorVm, ShellError> {
        environment_call(&computer, |client| async move {
            client.disconnect_connector(connection_id.as_ref()).await
        })
        .await
    }
}
