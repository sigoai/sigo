//! Interactive browser sign-in through the Accounts Service.

use std::time::Duration;

use aws_lc_rs::rand::{SecureRandom, SystemRandom};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use sha2::{Digest, Sha256};
use sigo_service_client::cli_sign_in::{
    CliSignInError, CliSignInRequest, CliSignInResult, CliSignInSession,
};
use sigo_service_client::{ServiceClient, ServiceError, ServiceOrigin};
use sigo_types::secret::SecretString;
use zeroize::Zeroizing;

use crate::child_env::launch_browser;
use crate::codes::ErrorCode;
use crate::output::{CliError, OutputWriter};

const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(300);
const POLL_INTERVAL: Duration = Duration::from_secs(1);

fn random_verifier() -> Result<SecretString, CliError> {
    let mut bytes = Zeroizing::new([0u8; 32]);
    SystemRandom::new()
        .fill(bytes.as_mut_slice())
        .map_err(|_| {
            CliError::new(
                ErrorCode::Failed,
                "Could not start browser sign-in.",
                "sigo login",
            )
        })?;
    Ok(SecretString::new(URL_SAFE_NO_PAD.encode(bytes.as_slice())))
}

pub async fn browser_sign_in(
    service: &ServiceOrigin,
    no_browser: bool,
    output: &mut OutputWriter<'_>,
) -> Result<CliSignInSession, CliError> {
    let verifier = random_verifier()?;
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.expose_secret().as_bytes()));
    let client = ServiceClient::new(service.clone()).map_err(|err| map_error(&err.into()))?;
    let request = client
        .start_cli_sign_in(&challenge)
        .await
        .map_err(|error| map_error(&error))?;

    if !no_browser && launch_browser(request.browser_url.as_str()).await {
        output.progress("Finish signing in in your browser.");
    } else {
        output.progress(&format!(
            "Open this URL in a browser to sign in:\n{}",
            request.browser_url
        ));
    }

    tokio::time::timeout(
        SIGN_IN_TIMEOUT,
        wait_for_sign_in(&client, &request, &verifier),
    )
    .await
    .map_err(|_| map_error(&CliSignInError::RequestUnavailable))?
}

async fn wait_for_sign_in(
    client: &ServiceClient,
    request: &CliSignInRequest,
    verifier: &SecretString,
) -> Result<CliSignInSession, CliError> {
    loop {
        match client.claim_cli_sign_in(request, verifier).await {
            Ok(CliSignInResult::Waiting) => {}
            Ok(CliSignInResult::Denied) => {
                return Err(CliError::new(
                    ErrorCode::Failed,
                    "Browser sign-in was denied.",
                    "sigo login",
                ));
            }
            Ok(CliSignInResult::Claimed(session)) => return Ok(session),
            Err(CliSignInError::Service(ServiceError::Http(error)))
                if error.is_timeout()
                    || error.is_connect()
                    || error.is_body()
                    || error
                        .status()
                        .is_some_and(|status| status.is_server_error()) => {}
            Err(error) => return Err(map_error(&error)),
        }
        tokio::time::sleep(POLL_INTERVAL).await;
    }
}

fn map_error(error: &CliSignInError) -> CliError {
    let message = match error {
        CliSignInError::ServiceUpdateRequired => {
            "This Service does not support CLI browser sign-in. Update the Service or choose a newer Service."
        }
        CliSignInError::CliUpdateRequired => "Update the Sigo CLI to sign in to this Service.",
        CliSignInError::RequestUnavailable => {
            "This browser sign-in request is no longer available."
        }
        CliSignInError::ProvidersUnavailable => {
            "Ask the Service administrator to configure a sign-in provider."
        }
        CliSignInError::RateLimited => "Too many sign-in attempts. Wait a minute and try again.",
        CliSignInError::Service(_) => {
            "Could not complete browser sign-in. Check that the Service is reachable."
        }
    };
    CliError::new(ErrorCode::Failed, message, "sigo login")
}
