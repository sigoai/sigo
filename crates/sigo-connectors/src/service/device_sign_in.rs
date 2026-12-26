//! Signing in with a code that the owner enters on a page of the service (ADR-0107).

use super::{
    ConnectorsServiceState, PollConnectorDeviceSignInRequest, PollConnectorDeviceSignInResponse,
    StartConnectorDeviceSignInRequest, StartConnectorDeviceSignInResponse, StatusCode, Trailer,
    codes,
};

impl ConnectorsServiceState {
    #[expect(
        clippy::unused_async,
        reason = "the sign-in itself comes with the catalog entry"
    )]
    pub async fn start_device_sign_in(
        &self,
        req: StartConnectorDeviceSignInRequest,
    ) -> Result<StartConnectorDeviceSignInResponse, Trailer> {
        let entry = self.require_catalog_entry(&req.connector_id)?;
        Err(Trailer::error(
            StatusCode::FailedPrecondition,
            codes::UNSUPPORTED,
            format!("{} does not sign in with a code.", entry.name),
        ))
    }

    #[expect(
        clippy::unused_async,
        reason = "the sign-in itself comes with the catalog entry"
    )]
    pub async fn poll_device_sign_in(
        &self,
        _req: PollConnectorDeviceSignInRequest,
    ) -> Result<PollConnectorDeviceSignInResponse, Trailer> {
        Err(Trailer::error(
            StatusCode::InvalidArgument,
            codes::INVALID_OAUTH_STATE,
            "This sign-in has ended. Nothing was changed. Start it again from Connectors.",
        ))
    }
}
