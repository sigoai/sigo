//! When Sigo asks a custom endpoint whether its model sees images (ADR-0124).

use sigo_types::id::ModelId;
use tokio::task::JoinSet;

use super::{ModelAccessServiceState, RequestError, StoredCredential, StoredSlotTarget};
use crate::probe::probe_custom_sight;

impl ModelAccessServiceState {
    /// Asks before a model of a custom endpoint is chosen, unless its answer is kept already. No
    /// answer keeps nothing: the model counts as one that cannot see, and the next choice or check
    /// asks again.
    pub(super) async fn learn_sight(&self, chosen: &StoredSlotTarget) -> Result<(), RequestError> {
        let Some(id) = &chosen.credential_id else {
            return Ok(());
        };
        let Some(credential) = self.store.get_credential(id).await? else {
            return Ok(());
        };
        if credential.mode != "custom_https"
            || self.store.kept_sight(id, &chosen.model_id).await?.is_some()
        {
            return Ok(());
        }
        let Some(api_key) = self.store.read_decrypted_secret(id).await? else {
            return Ok(());
        };
        self.ask(
            &credential,
            api_key.expose_secret(),
            vec![chosen.model_id.clone()],
        )
        .await
    }

    /// Asks again for each model that a Bot uses on this endpoint: it was checked, or got a new key.
    pub(super) async fn look_again(
        &self,
        credential: &StoredCredential,
        api_key: &str,
    ) -> Result<(), RequestError> {
        if credential.mode != "custom_https" {
            return Ok(());
        }
        let models = self.store.models_in_use(&credential.id).await?;
        self.ask(credential, api_key, models).await
    }

    /// All at once, so that several take no longer than one.
    async fn ask(
        &self,
        credential: &StoredCredential,
        api_key: &str,
        models: Vec<ModelId>,
    ) -> Result<(), RequestError> {
        let mut asked = JoinSet::new();
        for model in models {
            let (base_url, protocol) = (credential.base_url.clone(), credential.protocol.clone());
            let api_key = api_key.trim().to_owned();
            let allow_loopback = self.allow_loopback_custom;
            asked.spawn(async move {
                let key = (!api_key.is_empty()).then_some(api_key.as_str());
                let sees =
                    probe_custom_sight(&base_url, &protocol, key, &model, allow_loopback).await;
                (model, sees)
            });
        }
        while let Some(answered) = asked.join_next().await {
            if let Ok((model, Some(sees))) = answered {
                let now = self.clock.now().0;
                self.store
                    .keep_sight(&credential.id, &model, sees, now)
                    .await?;
            }
        }
        Ok(())
    }
}
