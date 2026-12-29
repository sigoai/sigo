//! Credential connection, replacement, probing, balance, and custom endpoint handlers.
use sigo_types::id::{BotId, CredentialId, IdError, ModelId};

use super::{
    DisconnectCredentialOutcome, ModelAccessServiceState, ModelStoreError, NormalizedModelError,
    ProviderProbeFailure, ReplaceCredentialSecretInput, RequestError, SaveCredentialInput,
    SecretString, StoredCredential, StoredSlotTarget, UnixMs, UpdateCredentialCheckInput,
    discover_custom_endpoint_models, fetch_credential_balance, find_slot_model_id_for_credential,
    get_model_provider, invalid_request, is_listed_provider, is_valid_protocol,
    probe_custom_endpoint, probe_model_provider,
};
use crate::ModelReadiness;
use crate::error::{credential_not_found, provider_already_connected};
use crate::probe::{CredentialBalance, CustomDiscoverySuccess, probe_custom_sight};
use crate::store::SlotConfig;

pub(super) struct ConnectedCredential {
    pub credential: StoredCredential,
    pub slots: Option<SlotConfig>,
    pub readiness: Option<ModelReadiness>,
}

pub(super) struct CredentialCheck {
    pub credential: StoredCredential,
    pub error_code: Option<String>,
}

impl ModelAccessServiceState {
    pub(super) async fn connect_credential(
        &self,
        provider: &str,
        key: &SecretString,
        model_id: Result<Option<ModelId>, IdError>,
        bot_id: Result<Option<BotId>, IdError>,
    ) -> Result<ConnectedCredential, RequestError> {
        let provider = provider.trim();
        let api_key = key.expose_secret().trim();

        if !is_listed_provider(provider) || api_key.is_empty() || api_key.len() > 4096 {
            return Err(invalid_request("Invalid provider or API key."));
        }
        if matches!(model_id, Err(IdError::TooLong { .. }))
            || matches!(bot_id, Err(IdError::TooLong { .. }))
        {
            return Err(invalid_request("Invalid modelId or botId."));
        }

        let bot_id = bot_id.map_err(crate::error::invalid_id("Invalid botId."))?;
        // Check bot existence and duplicate listed provider before probing.
        {
            if let Some(bot_id) = &bot_id {
                self.check_bot_exists(bot_id).await?;
            }
            let existing = self.store.list_credentials().await?;
            if existing.iter().any(|c| c.provider == provider) {
                return Err(provider_already_connected(provider));
            }
        }

        let provider_def = get_model_provider(provider)
            .ok_or_else(|| invalid_request("Unknown model provider."))?;
        let probe_model = model_id.map_err(crate::error::invalid_id("Invalid modelId."))?;
        let probe = probe_model_provider(
            provider,
            api_key,
            probe_model.as_ref(),
            self.provider_override(provider),
        )
        .await?;

        let now = self.clock.now().0;

        let protocol = provider_def.protocol.to_owned();

        let saved = match self
            .store
            .save_credential(SaveCredentialInput {
                provider: provider.to_owned(),
                mode: "byok_api".to_owned(),
                api_key: SecretString::new(api_key.to_owned()),
                base_url: None,
                status: "ok".to_owned(),
                checked_at: Some(UnixMs(now)),
                region: probe.region,
                protocol: Some(protocol),
                now_ms: UnixMs(now),
            })
            .await
        {
            Ok(cred) => cred,
            Err(ModelStoreError::ProviderConflict(p)) => {
                return Err(provider_already_connected(&p));
            }
            Err(err) => return Err(err.into()),
        };

        let (slots, readiness) = if let Some(bot_id) = &bot_id {
            let brain = StoredSlotTarget {
                mode: "byok_api".to_owned(),
                provider: provider.to_owned(),
                model_id: probe.model_id,
                credential_id: Some(saved.id.clone()),
                cli_kind: None,
                effort: None,
            };
            let upserted = self.store.upsert_bot_model(bot_id, &brain, now).await?;
            let r = self.readiness_of(bot_id).await?;
            (Some(upserted), Some(r))
        } else {
            (None, None)
        };

        self.notify_readiness_changed();
        Ok(ConnectedCredential {
            credential: saved,
            slots,
            readiness,
        })
    }

    pub(super) async fn discover_custom_models(
        &self,
        base_url: &str,
        protocol: &str,
        key: &SecretString,
    ) -> Result<CustomDiscoverySuccess, RequestError> {
        let base_url = base_url.trim();
        let protocol = protocol.trim();
        let api_key = key.expose_secret().trim();
        if base_url.is_empty()
            || base_url.len() > 2048
            || !is_valid_protocol(protocol)
            || api_key.len() > 4096
        {
            return Err(invalid_request("Invalid custom endpoint request."));
        }
        let key_opt = (!api_key.is_empty()).then_some(api_key);
        let res = discover_custom_endpoint_models(
            base_url,
            protocol,
            key_opt,
            self.allow_loopback_custom,
        )
        .await?;
        Ok(res)
    }

    pub(super) async fn connect_custom_endpoint(
        &self,
        base_url: &str,
        protocol: &str,
        key: &SecretString,
        model_id: Result<Option<ModelId>, IdError>,
        bot_id: Result<Option<BotId>, IdError>,
    ) -> Result<ConnectedCredential, RequestError> {
        let base_url = base_url.trim();
        let protocol = protocol.trim();
        let api_key = key.expose_secret().trim();

        if base_url.is_empty()
            || base_url.len() > 2048
            || !is_valid_protocol(protocol)
            || api_key.len() > 4096
            || matches!(model_id, Ok(None))
            || matches!(model_id, Err(IdError::TooLong { .. }))
            || matches!(bot_id, Err(IdError::TooLong { .. }))
        {
            return Err(invalid_request("Invalid custom endpoint connect request."));
        }

        let bot_id = bot_id.map_err(crate::error::invalid_id("Invalid botId."))?;
        if let Some(bot_id) = &bot_id {
            self.check_bot_exists(bot_id).await?;
        }

        let key_opt = (!api_key.is_empty()).then_some(api_key);
        let model_id = model_id
            .map_err(crate::error::invalid_id("Invalid modelId."))?
            .ok_or_else(|| invalid_request("Invalid custom endpoint connect request."))?;
        let probe = probe_custom_endpoint(
            base_url,
            protocol,
            key_opt,
            &model_id,
            self.allow_loopback_custom,
        )
        .await?;
        let sees_images = probe_custom_sight(
            &probe.normalized_url,
            protocol,
            key_opt,
            &model_id,
            self.allow_loopback_custom,
        )
        .await;

        let now = self.clock.now().0;

        let protocol_owned = protocol.to_owned();

        let saved = self
            .store
            .save_credential(SaveCredentialInput {
                provider: "custom".to_owned(),
                mode: "custom_https".to_owned(),
                api_key: SecretString::new(api_key.to_owned()),
                base_url: Some(probe.normalized_url.clone()),
                status: "ok".to_owned(),
                checked_at: Some(UnixMs(now)),
                region: None,
                protocol: Some(protocol_owned),
                now_ms: UnixMs(now),
            })
            .await?;
        if let Some(sees_images) = sees_images {
            self.store
                .keep_sight(&saved.id, &model_id, sees_images, now)
                .await?;
        }

        let (slots, readiness) = if let Some(bot_id) = &bot_id {
            let brain = StoredSlotTarget {
                mode: "custom_https".to_owned(),
                provider: "custom".to_owned(),
                model_id,
                credential_id: Some(saved.id.clone()),
                cli_kind: None,
                effort: None,
            };
            let upserted = self.store.upsert_bot_model(bot_id, &brain, now).await?;
            let r = self.readiness_of(bot_id).await?;
            (Some(upserted), Some(r))
        } else {
            (None, None)
        };

        self.notify_readiness_changed();
        Ok(ConnectedCredential {
            credential: saved,
            slots,
            readiness,
        })
    }

    pub(super) async fn probe_stored_credential(
        &self,
        existing: &StoredCredential,
        api_key: &str,
        explicit_model_id: Option<&ModelId>,
    ) -> Result<Option<String>, ProviderProbeFailure> {
        if existing.provider == "custom" || !existing.base_url.is_empty() {
            if existing.base_url.is_empty() {
                return Err(ProviderProbeFailure::new(
                    "network_error",
                    NormalizedModelError {
                        kind: "invalid_request".to_owned(),
                        code: "base_url_required".to_owned(),
                        message: "Custom endpoints require a base URL.".to_owned(),
                        retryable: false,
                        billing_mode: Some(existing.mode.clone()),
                        resets_at: None,
                        http_status: None,
                    },
                ));
            }
            let protocol = if existing.protocol.is_empty() {
                "openai-completions"
            } else {
                existing.protocol.as_str()
            };
            let key_opt = (!api_key.trim().is_empty()).then_some(api_key.trim());
            let mut probe_model_id = explicit_model_id.cloned();
            if probe_model_id.is_none() {
                probe_model_id = find_slot_model_id_for_credential(&self.store, &existing.id).await;
            }
            if probe_model_id.is_none() {
                let discovered = discover_custom_endpoint_models(
                    &existing.base_url,
                    protocol,
                    key_opt,
                    self.allow_loopback_custom,
                )
                .await?;
                probe_model_id = discovered.models.into_iter().next();
            }
            let Some(target_model) = probe_model_id else {
                return Err(ProviderProbeFailure::new(
                    "model_unavailable",
                    NormalizedModelError {
                        kind: "invalid_request".to_owned(),
                        code: "model_unavailable".to_owned(),
                        message: "No model was found on this custom endpoint to verify the key."
                            .to_owned(),
                        retryable: false,
                        billing_mode: Some(existing.mode.clone()),
                        resets_at: None,
                        http_status: None,
                    },
                ));
            };
            let _ = probe_custom_endpoint(
                &existing.base_url,
                protocol,
                key_opt,
                &target_model,
                self.allow_loopback_custom,
            )
            .await?;
            return Ok((!existing.region.is_empty()).then(|| existing.region.clone()));
        }

        let probe = probe_model_provider(
            &existing.provider,
            api_key,
            explicit_model_id,
            self.provider_override(&existing.provider),
        )
        .await?;
        Ok(probe
            .region
            .or_else(|| (!existing.region.is_empty()).then(|| existing.region.clone())))
    }

    pub(super) async fn replace_credential(
        &self,
        cred_id: CredentialId,
        key: &SecretString,
        model_id: Result<Option<ModelId>, IdError>,
    ) -> Result<StoredCredential, RequestError> {
        let api_key = key.expose_secret().trim();
        if api_key.is_empty()
            || api_key.len() > 4096
            || matches!(model_id, Err(IdError::TooLong { .. }))
        {
            return Err(invalid_request("Invalid replace credential request."));
        }

        let existing = self
            .store
            .get_credential(&cred_id)
            .await?
            .ok_or_else(credential_not_found)?;

        let model_opt = model_id.map_err(crate::error::invalid_id("Invalid modelId."))?;
        let region = self
            .probe_stored_credential(&existing, api_key, model_opt.as_ref())
            .await?;

        let now = self.clock.now().0;

        let updated = self
            .store
            .replace_credential_secret(ReplaceCredentialSecretInput {
                id: existing.id,
                api_key: SecretString::new(api_key.to_owned()),
                status: "ok".to_owned(),
                checked_at: now,
                region,
                now_ms: now,
            })
            .await?
            .ok_or_else(credential_not_found)?;
        self.look_again(&updated, api_key).await?;

        self.notify_readiness_changed();
        Ok(updated)
    }

    pub(super) async fn recheck_credential(
        &self,
        cred_id: CredentialId,
    ) -> Result<CredentialCheck, RequestError> {
        let (existing, api_key) = {
            let cred = self.store.get_credential(&cred_id).await?;
            let secret = match cred {
                Some(_) => self.store.read_decrypted_secret(&cred_id).await?,
                None => None,
            };
            (cred, secret)
        };
        let (Some(existing), Some(api_key)) = (existing, api_key) else {
            return Err(credential_not_found());
        };

        let probe_res = self
            .probe_stored_credential(&existing, api_key.expose_secret(), None)
            .await;
        let (probe_ok, error_code, resolved_region) = match probe_res {
            Ok(region) => (true, None, region),
            Err(failure) => (
                false,
                Some(failure.error_code),
                (!existing.region.is_empty()).then(|| existing.region.clone()),
            ),
        };

        let next_status = if probe_ok {
            "ok".to_owned()
        } else {
            match error_code.as_deref() {
                Some("invalid_key") => "invalid_key".to_owned(),
                Some("out_of_credit") => "out_of_credit".to_owned(),
                _ => existing.status.clone(),
            }
        };

        let now = self.clock.now().0;

        let updated = self
            .store
            .update_credential_check_status(UpdateCredentialCheckInput {
                id: existing.id,
                status: next_status,
                checked_at: now,
                region: resolved_region,
                now_ms: now,
            })
            .await?
            .ok_or_else(credential_not_found)?;
        if error_code.is_none() {
            self.look_again(&updated, api_key.expose_secret()).await?;
        }

        self.notify_readiness_changed();
        Ok(CredentialCheck {
            credential: updated,
            error_code,
        })
    }

    pub(super) async fn disconnect_credential(
        &self,
        cred_id: CredentialId,
        replacement: Option<StoredSlotTarget>,
    ) -> Result<Vec<BotId>, RequestError> {
        if let Some(ref replacement) = replacement
            && replacement.credential_id.as_ref() == Some(&cred_id)
        {
            return Err(RequestError::Model(NormalizedModelError {
                kind: "invalid_request".to_owned(),
                code: "invalid_replacement_model".to_owned(),
                message: "Choose a different model than the credential being disconnected."
                    .to_owned(),
                retryable: false,
                billing_mode: None,
                resets_at: None,
                http_status: None,
            }));
        }

        if let Some(replacement) = &replacement {
            self.learn_sight(replacement).await?;
        }
        let outcome = self
            .store
            .disconnect_credential(&cred_id, replacement, self.clock.now().0)
            .await?;

        match outcome {
            DisconnectCredentialOutcome::NotFound => Err(credential_not_found()),
            DisconnectCredentialOutcome::InUse(_) => Err(RequestError::Model(NormalizedModelError {
                kind: "invalid_request".to_owned(),
                code: "credential_in_use".to_owned(),
                message: "Choose a replacement model for the Bots using this key before disconnecting."
                    .to_owned(),
                retryable: false,
                billing_mode: None,
                resets_at: None,
                http_status: None,
            })),
            DisconnectCredentialOutcome::Disconnected(updated_bot_ids) => {
                self.notify_readiness_changed();
                Ok(updated_bot_ids)
            }
        }
    }

    pub(super) async fn get_credential_balance(
        &self,
        cred_id: CredentialId,
    ) -> Result<CredentialBalance, RequestError> {
        let (existing, api_key) = {
            let cred = self.store.get_credential(&cred_id).await?;
            let secret = match cred {
                Some(_) => self.store.read_decrypted_secret(&cred_id).await?,
                None => None,
            };
            (cred, secret)
        };
        let (Some(existing), Some(api_key)) = (existing, api_key) else {
            return Err(credential_not_found());
        };

        let region = (!existing.region.is_empty()).then_some(existing.region.as_str());
        let override_url = self.provider_override(&existing.provider);
        Ok(fetch_credential_balance(
            &existing.id,
            &existing.provider,
            api_key.expose_secret(),
            region,
            override_url,
        )
        .await)
    }
}
