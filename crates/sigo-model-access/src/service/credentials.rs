//! Credential connection, replacement, probing, balance, and custom endpoint handlers.

use super::{
    ConnectCredentialRequest, ConnectCredentialResponse, ConnectCustomEndpointRequest,
    ConnectCustomEndpointResponse, DisconnectCredentialOutcome, DisconnectCredentialRequest,
    DisconnectCredentialResponse, DiscoverCustomModelsRequest, DiscoverCustomModelsResponse,
    GetCredentialBalanceRequest, GetCredentialBalanceResponse, ModelAccessServiceState,
    ModelCredentialSummary, ModelSlotTarget, ModelStoreError, NormalizedModelError,
    ProviderProbeFailure, RecheckCredentialRequest, RecheckCredentialResponse,
    ReplaceCredentialRequest, ReplaceCredentialResponse, ReplaceCredentialSecretInput,
    SaveCredentialInput, SecretString, Trailer, UnixMs, UpdateCredentialCheckInput,
    credential_not_found_trailer, discover_custom_endpoint_models, fetch_credential_balance,
    find_slot_model_id_for_credential, get_model_provider, internal_err, invalid_request,
    is_listed_provider, is_valid_protocol, model_error_trailer, probe_custom_endpoint,
    probe_model_provider, provider_already_connected_trailer, store_err, validate_slot_target,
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

        // Check bot existence and duplicate listed provider before probing.
        {
            let state = self.clone();
            let provider_owned = provider.to_owned();
            let bot_id_owned = bot_id.to_owned();
            tokio::task::spawn_blocking(move || -> Result<(), Trailer> {
                if !bot_id_owned.is_empty() {
                    state.check_bot_exists(&bot_id_owned)?;
                }
                let existing = state.store.list_credentials().map_err(store_err)?;
                if existing.iter().any(|c| c.provider == provider_owned) {
                    return Err(provider_already_connected_trailer(&provider_owned));
                }
                Ok(())
            })
            .await
            .map_err(internal_err)??;
        }

        let provider_def = get_model_provider(provider)
            .ok_or_else(|| invalid_request("Unknown model provider."))?;
        let probe_model = if model_id.is_empty() {
            None
        } else {
            Some(model_id)
        };
        let probe = probe_model_provider(
            provider,
            api_key,
            probe_model,
            self.provider_override(provider),
        )
        .await
        .map_err(|failure| model_error_trailer(*failure.error))?;

        let now = self.clock.now().0;
        let state = self.clone();
        let provider_owned = provider.to_owned();
        let api_key_owned = SecretString::new(api_key.to_owned());
        let bot_id_owned = bot_id.to_owned();
        let protocol = provider_def.protocol.to_owned();

        tokio::task::spawn_blocking(move || {
            let saved = match state.store.save_credential(SaveCredentialInput {
                provider: provider_owned.clone(),
                mode: "byok_api".to_owned(),
                api_key: api_key_owned,
                base_url: None,
                status: "ok".to_owned(),
                checked_at: Some(UnixMs(now)),
                region: probe.region,
                protocol: Some(protocol),
                now_ms: UnixMs(now),
            }) {
                Ok(cred) => cred,
                Err(ModelStoreError::ProviderConflict(p)) => {
                    return Err(provider_already_connected_trailer(&p));
                }
                Err(err) => return Err(store_err(err)),
            };

            let (slots, readiness) = if bot_id_owned.is_empty() {
                (None, None)
            } else {
                let brain = ModelSlotTarget {
                    mode: "byok_api".to_owned(),
                    provider: provider_owned,
                    model_id: probe.model_id,
                    credential_id: saved.id.clone(),
                    cli_kind: String::new(),
                    effort: String::new(),
                };
                let routine = state
                    .store
                    .get_routine_model_override(&bot_id_owned)
                    .map_err(store_err)?;
                let upserted = state
                    .store
                    .upsert_bot_model(&bot_id_owned, &brain, routine.as_ref(), now)
                    .map_err(store_err)?;
                let r = state.readiness_of_sync(&bot_id_owned)?;
                (Some(upserted), Some(r))
            };

            state.notify_readiness_changed();
            Ok(ConnectCredentialResponse {
                credential: Some(saved),
                slots,
                readiness,
            })
        })
        .await
        .map_err(internal_err)?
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
            models: res.models,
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

        if !bot_id.is_empty() {
            let state = self.clone();
            let bot_id_owned = bot_id.to_owned();
            tokio::task::spawn_blocking(move || state.check_bot_exists(&bot_id_owned))
                .await
                .map_err(internal_err)??;
        }

        let key_opt = (!api_key.is_empty()).then_some(api_key);
        let probe = probe_custom_endpoint(
            base_url,
            protocol,
            key_opt,
            model_id,
            self.allow_loopback_custom,
        )
        .await
        .map_err(|failure| model_error_trailer(*failure.error))?;

        let now = self.clock.now().0;
        let state = self.clone();
        let api_key_owned = SecretString::new(api_key.to_owned());
        let protocol_owned = protocol.to_owned();
        let model_id_owned = model_id.to_owned();
        let bot_id_owned = bot_id.to_owned();

        tokio::task::spawn_blocking(move || {
            let saved = state
                .store
                .save_credential(SaveCredentialInput {
                    provider: "custom".to_owned(),
                    mode: "custom_https".to_owned(),
                    api_key: api_key_owned,
                    base_url: Some(probe.normalized_url),
                    status: "ok".to_owned(),
                    checked_at: Some(UnixMs(now)),
                    region: None,
                    protocol: Some(protocol_owned),
                    now_ms: UnixMs(now),
                })
                .map_err(store_err)?;

            let (slots, readiness) = if bot_id_owned.is_empty() {
                (None, None)
            } else {
                let brain = ModelSlotTarget {
                    mode: "custom_https".to_owned(),
                    provider: "custom".to_owned(),
                    model_id: model_id_owned,
                    credential_id: saved.id.clone(),
                    cli_kind: String::new(),
                    effort: String::new(),
                };
                let routine = state
                    .store
                    .get_routine_model_override(&bot_id_owned)
                    .map_err(store_err)?;
                let upserted = state
                    .store
                    .upsert_bot_model(&bot_id_owned, &brain, routine.as_ref(), now)
                    .map_err(store_err)?;
                let r = state.readiness_of_sync(&bot_id_owned)?;
                (Some(upserted), Some(r))
            };

            state.notify_readiness_changed();
            Ok(ConnectCustomEndpointResponse {
                credential: Some(saved),
                slots,
                readiness,
            })
        })
        .await
        .map_err(internal_err)?
    }

    pub(super) async fn probe_stored_credential(
        &self,
        existing: &ModelCredentialSummary,
        api_key: &str,
        explicit_model_id: Option<&str>,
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
            let mut probe_model_id = explicit_model_id
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned);
            if probe_model_id.is_none() {
                let store = self.store.clone();
                let cred_id = existing.id.clone();
                probe_model_id = tokio::task::spawn_blocking(move || {
                    find_slot_model_id_for_credential(&store, &cred_id)
                })
                .await
                .ok()
                .flatten();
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
        let cred_id = req.credential_id.trim();
        let api_key = req.api_key.trim();
        let model_id = req.model_id.trim();
        if cred_id.is_empty()
            || cred_id.len() > 128
            || api_key.is_empty()
            || api_key.len() > 4096
            || model_id.len() > 200
        {
            return Err(invalid_request("Invalid replace credential request."));
        }

        let existing = {
            let store = self.store.clone();
            let id = cred_id.to_owned();
            tokio::task::spawn_blocking(move || store.get_credential(&id))
                .await
                .map_err(internal_err)?
                .map_err(store_err)?
        }
        .ok_or_else(credential_not_found_trailer)?;

        let model_opt = (!model_id.is_empty()).then_some(model_id);
        let region = self
            .probe_stored_credential(&existing, api_key, model_opt)
            .await
            .map_err(|failure| model_error_trailer(*failure.error))?;

        let now = self.clock.now().0;
        let store = self.store.clone();
        let id = existing.id.clone();
        let api_key_owned = SecretString::new(api_key.to_owned());
        let updated = tokio::task::spawn_blocking(move || {
            store.replace_credential_secret(ReplaceCredentialSecretInput {
                id,
                api_key: api_key_owned,
                status: "ok".to_owned(),
                checked_at: now,
                region,
                now_ms: now,
            })
        })
        .await
        .map_err(internal_err)?
        .map_err(store_err)?
        .ok_or_else(credential_not_found_trailer)?;

        self.notify_readiness_changed();
        Ok(ReplaceCredentialResponse {
            credential: Some(updated),
        })
    }

    pub(super) async fn recheck_credential(
        &self,
        req: RecheckCredentialRequest,
    ) -> Result<RecheckCredentialResponse, Trailer> {
        let cred_id = req.credential_id.trim();
        if cred_id.is_empty() || cred_id.len() > 128 {
            return Err(invalid_request("Invalid credentialId."));
        }

        let (existing, api_key) = {
            let store = self.store.clone();
            let id = cred_id.to_owned();
            tokio::task::spawn_blocking(move || -> Result<_, ModelStoreError> {
                let cred = store.get_credential(&id)?;
                let secret = match cred {
                    Some(_) => store.read_decrypted_secret(&id)?,
                    None => None,
                };
                Ok((cred, secret))
            })
            .await
            .map_err(internal_err)?
            .map_err(store_err)?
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
        let store = self.store.clone();
        let id = existing.id.clone();
        let updated = tokio::task::spawn_blocking(move || {
            store.update_credential_check_status(UpdateCredentialCheckInput {
                id,
                status: next_status,
                checked_at: now,
                region: resolved_region,
                now_ms: now,
            })
        })
        .await
        .map_err(internal_err)?
        .map_err(store_err)?
        .ok_or_else(credential_not_found_trailer)?;

        self.notify_readiness_changed();
        Ok(RecheckCredentialResponse {
            credential: Some(updated),
            ok: probe_ok,
            error_code: error_code.unwrap_or_default(),
        })
    }

    pub(super) fn disconnect_credential_sync(
        &self,
        req: DisconnectCredentialRequest,
    ) -> Result<DisconnectCredentialResponse, Trailer> {
        let cred_id = req.credential_id.trim();
        if cred_id.is_empty() || cred_id.len() > 128 {
            return Err(invalid_request("Invalid credentialId."));
        }
        if let Some(ref replacement) = req.replacement {
            validate_slot_target(replacement)?;
            if replacement.credential_id == cred_id {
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
            .disconnect_credential(cred_id, req.replacement, self.clock.now().0)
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
                    credential_id: cred_id.to_owned(),
                    updated_bot_ids,
                })
            }
        }
    }

    pub(super) async fn get_credential_balance(
        &self,
        req: GetCredentialBalanceRequest,
    ) -> Result<GetCredentialBalanceResponse, Trailer> {
        let cred_id = req.credential_id.trim();
        if cred_id.is_empty() || cred_id.len() > 128 {
            return Err(invalid_request("Invalid credentialId."));
        }

        let (existing, api_key) = {
            let store = self.store.clone();
            let id = cred_id.to_owned();
            tokio::task::spawn_blocking(move || -> Result<_, ModelStoreError> {
                let cred = store.get_credential(&id)?;
                let secret = match cred {
                    Some(_) => store.read_decrypted_secret(&id)?,
                    None => None,
                };
                Ok((cred, secret))
            })
            .await
            .map_err(internal_err)?
            .map_err(store_err)?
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
