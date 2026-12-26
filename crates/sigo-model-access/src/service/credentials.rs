//! Credential connection, replacement, probing, balance, and custom endpoint handlers.
use sigo_types::id::{BotId, CredentialId, ModelId};

use super::{
    ConnectCredentialRequest, ConnectCredentialResponse, ConnectCustomEndpointRequest,
    ConnectCustomEndpointResponse, DisconnectCredentialOutcome, DisconnectCredentialRequest,
    DisconnectCredentialResponse, DiscoverCustomModelsRequest, DiscoverCustomModelsResponse,
    GetCredentialBalanceRequest, GetCredentialBalanceResponse, ModelAccessServiceState,
    ModelStoreError, NormalizedModelError, ProviderProbeFailure, RecheckCredentialRequest,
    RecheckCredentialResponse, ReplaceCredentialRequest, ReplaceCredentialResponse,
    ReplaceCredentialSecretInput, SaveCredentialInput, SecretString, StoredCredential,
    StoredSlotTarget, Trailer, UnixMs, UpdateCredentialCheckInput, credential_not_found_trailer,
    discover_custom_endpoint_models, fetch_credential_balance, find_slot_model_id_for_credential,
    get_model_provider, invalid_request, is_listed_provider, is_valid_protocol,
    model_error_trailer, probe_custom_endpoint, probe_model_provider,
    provider_already_connected_trailer, store_err, validate_slot_target,
};

impl ModelAccessServiceState {
    pub(super) async fn connect_credential(
        &self,
        req: ConnectCredentialRequest,
    ) -> Result<ConnectCredentialResponse, Trailer> {
        let provider = req.provider.trim();
        let api_key = req.api_key.trim();
        let model_id = req.model_id.trim();
        let bot_id = req.bot_id.trim();

        if !is_listed_provider(provider) || api_key.is_empty() || api_key.len() > 4096 {
            return Err(invalid_request("Invalid provider or API key."));
        }
        if model_id.len() > 200 || bot_id.len() > 128 {
            return Err(invalid_request("Invalid modelId or botId."));
        }

        let bot_id = (!bot_id.is_empty())
            .then(|| bot_id.parse::<BotId>())
            .transpose()
            .map_err(|_| invalid_request("Invalid botId."))?;
        // Check bot existence and duplicate listed provider before probing.
        {
            if let Some(bot_id) = &bot_id {
                self.check_bot_exists(bot_id).await?;
            }
            let existing = self.store.list_credentials().await.map_err(store_err)?;
            if existing.iter().any(|c| c.provider == provider) {
                return Err(provider_already_connected_trailer(provider));
            }
        }

        let provider_def = get_model_provider(provider)
            .ok_or_else(|| invalid_request("Unknown model provider."))?;
        let probe_model = if model_id.is_empty() {
            None
        } else {
            Some(
                model_id
                    .parse::<ModelId>()
                    .map_err(|_| invalid_request("Invalid modelId."))?,
            )
        };
        let probe = probe_model_provider(
            provider,
            api_key,
            probe_model.as_ref(),
            self.provider_override(provider),
        )
        .await
        .map_err(|failure| model_error_trailer(*failure.error))?;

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
                return Err(provider_already_connected_trailer(&p));
            }
            Err(err) => return Err(store_err(err)),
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
            let routine = self
                .store
                .get_routine_model_override(bot_id)
                .await
                .map_err(store_err)?;
            let upserted = self
                .store
                .upsert_bot_model(bot_id, &brain, routine.as_ref(), now)
                .await
                .map_err(store_err)?;
            let r = self.readiness_of(bot_id).await?;
            (Some(upserted.into()), Some(r))
        } else {
            (None, None)
        };

        self.notify_readiness_changed();
        Ok(ConnectCredentialResponse {
            credential: Some(saved.into()),
            slots,
            readiness,
        })
    }

    pub(super) async fn discover_custom_models(
        &self,
        req: DiscoverCustomModelsRequest,
    ) -> Result<DiscoverCustomModelsResponse, Trailer> {
        let base_url = req.base_url.trim();
        let protocol = req.protocol.trim();
        let api_key = req.api_key.trim();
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
        .await
        .map_err(|failure| model_error_trailer(*failure.error))?;
        Ok(DiscoverCustomModelsResponse {
            normalized_base_url: res.normalized_url,
            models: res.models.into_iter().map(ModelId::into_inner).collect(),
        })
    }

    pub(super) async fn connect_custom_endpoint(
        &self,
        req: ConnectCustomEndpointRequest,
    ) -> Result<ConnectCustomEndpointResponse, Trailer> {
        let base_url = req.base_url.trim();
        let protocol = req.protocol.trim();
        let api_key = req.api_key.trim();
        let model_id = req.model_id.trim();
        let bot_id = req.bot_id.trim();

        if base_url.is_empty()
            || base_url.len() > 2048
            || !is_valid_protocol(protocol)
            || api_key.len() > 4096
            || model_id.is_empty()
            || model_id.len() > 200
            || bot_id.len() > 128
        {
            return Err(invalid_request("Invalid custom endpoint connect request."));
        }

        let bot_id = (!bot_id.is_empty())
            .then(|| bot_id.parse::<BotId>())
            .transpose()
            .map_err(|_| invalid_request("Invalid botId."))?;
        if let Some(bot_id) = &bot_id {
            self.check_bot_exists(bot_id).await?;
        }

        let key_opt = (!api_key.is_empty()).then_some(api_key);
        let model_id: ModelId = model_id
            .parse()
            .map_err(|_| invalid_request("Invalid modelId."))?;
        let probe = probe_custom_endpoint(
            base_url,
            protocol,
            key_opt,
            &model_id,
            self.allow_loopback_custom,
        )
        .await
        .map_err(|failure| model_error_trailer(*failure.error))?;

        let now = self.clock.now().0;

        let protocol_owned = protocol.to_owned();

        let saved = self
            .store
            .save_credential(SaveCredentialInput {
                provider: "custom".to_owned(),
                mode: "custom_https".to_owned(),
                api_key: SecretString::new(api_key.to_owned()),
                base_url: Some(probe.normalized_url),
                status: "ok".to_owned(),
                checked_at: Some(UnixMs(now)),
                region: None,
                protocol: Some(protocol_owned),
                now_ms: UnixMs(now),
            })
            .await
            .map_err(store_err)?;

        let (slots, readiness) = if let Some(bot_id) = &bot_id {
            let brain = StoredSlotTarget {
                mode: "custom_https".to_owned(),
                provider: "custom".to_owned(),
                model_id,
                credential_id: Some(saved.id.clone()),
                cli_kind: None,
                effort: None,
            };
            let routine = self
                .store
                .get_routine_model_override(bot_id)
                .await
                .map_err(store_err)?;
            let upserted = self
                .store
                .upsert_bot_model(bot_id, &brain, routine.as_ref(), now)
                .await
                .map_err(store_err)?;
            let r = self.readiness_of(bot_id).await?;
            (Some(upserted.into()), Some(r))
        } else {
            (None, None)
        };

        self.notify_readiness_changed();
        Ok(ConnectCustomEndpointResponse {
            credential: Some(saved.into()),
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
        req: ReplaceCredentialRequest,
    ) -> Result<ReplaceCredentialResponse, Trailer> {
        let cred_id: CredentialId = req
            .credential_id
            .trim()
            .parse()
            .map_err(|_| invalid_request("Invalid credentialId."))?;
        let api_key = req.api_key.trim();
        let model_id = req.model_id.trim();
        if api_key.is_empty() || api_key.len() > 4096 || model_id.len() > 200 {
            return Err(invalid_request("Invalid replace credential request."));
        }

        let existing = {
            self.store
                .get_credential(&cred_id)
                .await
                .map_err(store_err)?
        }
        .ok_or_else(credential_not_found_trailer)?;

        let model_opt = (!model_id.is_empty())
            .then(|| model_id.parse::<ModelId>())
            .transpose()
            .map_err(|_| invalid_request("Invalid modelId."))?;
        let region = self
            .probe_stored_credential(&existing, api_key, model_opt.as_ref())
            .await
            .map_err(|failure| model_error_trailer(*failure.error))?;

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
            .await
            .map_err(store_err)?
            .ok_or_else(credential_not_found_trailer)?;

        self.notify_readiness_changed();
        Ok(ReplaceCredentialResponse {
            credential: Some(updated.into()),
        })
    }

    pub(super) async fn recheck_credential(
        &self,
        req: RecheckCredentialRequest,
    ) -> Result<RecheckCredentialResponse, Trailer> {
        let cred_id: CredentialId = req
            .credential_id
            .trim()
            .parse()
            .map_err(|_| invalid_request("Invalid credentialId."))?;

        let (existing, api_key) = {
            let cred = self
                .store
                .get_credential(&cred_id)
                .await
                .map_err(store_err)?;
            let secret = match cred {
                Some(_) => self
                    .store
                    .read_decrypted_secret(&cred_id)
                    .await
                    .map_err(store_err)?,
                None => None,
            };
            (cred, secret)
        };
        let (Some(existing), Some(api_key)) = (existing, api_key) else {
            return Err(credential_not_found_trailer());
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
            .await
            .map_err(store_err)?
            .ok_or_else(credential_not_found_trailer)?;

        self.notify_readiness_changed();
        Ok(RecheckCredentialResponse {
            credential: Some(updated.into()),
            ok: probe_ok,
            error_code: error_code.unwrap_or_default(),
        })
    }

    pub(super) async fn disconnect_credential(
        &self,
        req: DisconnectCredentialRequest,
    ) -> Result<DisconnectCredentialResponse, Trailer> {
        let cred_id: CredentialId = req
            .credential_id
            .trim()
            .parse()
            .map_err(|_| invalid_request("Invalid credentialId."))?;
        let replacement = req.replacement.map(validate_slot_target).transpose()?;
        if let Some(ref replacement) = replacement {
            if replacement.credential_id.as_ref() == Some(&cred_id) {
                return Err(model_error_trailer(NormalizedModelError {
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
        }

        let outcome = self
            .store
            .disconnect_credential(&cred_id, replacement, self.clock.now().0)
            .await
            .map_err(store_err)?;

        match outcome {
            DisconnectCredentialOutcome::NotFound => Err(credential_not_found_trailer()),
            DisconnectCredentialOutcome::InUse(_) => Err(model_error_trailer(NormalizedModelError {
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
                Ok(DisconnectCredentialResponse {
                    deleted: true,
                    credential_id: cred_id.into_inner(),
                    updated_bot_ids: updated_bot_ids.into_iter().map(BotId::into_inner).collect(),
                })
            }
        }
    }

    pub(super) async fn get_credential_balance(
        &self,
        req: GetCredentialBalanceRequest,
    ) -> Result<GetCredentialBalanceResponse, Trailer> {
        let cred_id: CredentialId = req
            .credential_id
            .trim()
            .parse()
            .map_err(|_| invalid_request("Invalid credentialId."))?;

        let (existing, api_key) = {
            let cred = self
                .store
                .get_credential(&cred_id)
                .await
                .map_err(store_err)?;
            let secret = match cred {
                Some(_) => self
                    .store
                    .read_decrypted_secret(&cred_id)
                    .await
                    .map_err(store_err)?,
                None => None,
            };
            (cred, secret)
        };
        let (Some(existing), Some(api_key)) = (existing, api_key) else {
            return Err(credential_not_found_trailer());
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
