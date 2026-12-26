//! Native `ConnectorsService` calls of Settings > Connectors (SIGO-1364). A sign-in token never
//! reaches the client, so nothing here is secret.

use sigo_environment_client::{ConnectorsInfo, DisconnectConnectorInfo};

use crate::computers::ComputersManager;
use crate::state::ShellError;

pub(crate) async fn list(
    computers: &ComputersManager,
    environment_id: &str,
) -> Result<ConnectorsInfo, ShellError> {
    let (client, _) = computers.resolve_environment_client(environment_id).await?;
    client
        .list_connectors()
        .await
        .map_err(|err| ShellError::Workbench(err.to_string()))
}

pub(crate) async fn disconnect(
    computers: &ComputersManager,
    environment_id: &str,
    connection_id: &str,
) -> Result<DisconnectConnectorInfo, ShellError> {
    let (client, _) = computers.resolve_environment_client(environment_id).await?;
    client
        .disconnect_connector(connection_id)
        .await
        .map_err(|err| ShellError::Workbench(err.to_string()))
}
