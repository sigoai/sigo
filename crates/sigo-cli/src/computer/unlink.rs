use super::{
    CliError, DeviceSessionOutcome, EndedLink, EnvironmentLinkStatusRequest, ErrorCode,
    LinkEnd, OutputWriter, Serialize, ServiceClient, ServiceError, ServiceOrigin,
    acquire_account_link_lock, cli_state_dir, confirm_change, load_or_create_environment_id,
    mark_local_account_link_ended, notify_daemon_refresh_link_best_effort, read_local_account_link,
    with_device_session,
};

#[derive(Serialize)]
struct UnlinkRecord {
    #[serde(rename = "type")]
    record_type: &'static str,
}

pub async fn run_unlink(yes: bool, output: &mut OutputWriter<'_>) -> Result<(), CliError> {
    enum LocalUnlinkStep {
        Unlinked,
        WrongAccount,
        LinkChanged,
    }

    let state_dir = cli_state_dir();
    let link = read_local_account_link(&state_dir).await;
    let Some(link) = link.filter(|l| l.ended.is_none()) else {
        output.result(
            &UnlinkRecord {
                record_type: "unlink",
            },
            "This computer is unlinked. Run sigo device list to manage trusted devices.",
        );
        return Ok(());
    };

    confirm_change(yes, "Unlink this computer from its account?", "sigo unlink")?;

    let service = ServiceOrigin::parse(&link.service).map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "Could not confirm this computer's account link.",
            "sigo status",
        )
    })?;
    let environment_id = load_or_create_environment_id(&state_dir)
        .await
        .map_err(|_| {
            CliError::new(
                ErrorCode::Failed,
                "Could not confirm this computer's account link.",
                "sigo status",
            )
        })?;

    let client = ServiceClient::new(service.clone()).map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "Could not confirm this computer's account link.",
            "sigo status",
        )
    })?;
    let status = client
        .environment_link_status(&EnvironmentLinkStatusRequest {
            environment_id: environment_id.clone(),
            account_id: link.account_id.clone(),
            include_active: Some(true),
            public_key: None,
        })
        .await
        .map_err(|_| {
            CliError::new(
                ErrorCode::Failed,
                "Could not confirm this computer's account link.",
                "sigo status",
            )
        })?;

    if !status.linked {
        let _lock = acquire_account_link_lock(&state_dir).await.map_err(|_| {
            CliError::new(
                ErrorCode::Failed,
                "Could not confirm this computer's account link.",
                "sigo status",
            )
        })?;
        let current = read_local_account_link(&state_dir).await;
        let matches = current.as_ref().is_some_and(|c| {
            c.service == link.service
                && c.account_id == link.account_id
                && c.linked_at == link.linked_at
        });
        if !matches {
            return Err(CliError::new(
                ErrorCode::Failed,
                "This computer's account link changed. Run sigo unlink again to confirm the new link.",
                "sigo unlink",
            ));
        }
        let _ = mark_local_account_link_ended(&state_dir, &link, EndedLink::now(LinkEnd::Unlinked))
            .await;
        notify_daemon_refresh_link_best_effort(&state_dir).await;
        output.result(
            &UnlinkRecord {
                record_type: "unlink",
            },
            "This computer is unlinked. Run sigo device list to manage trusted devices.",
        );
        return Ok(());
    }

    let Some(generation) = status.generation else {
        return Err(CliError::new(
            ErrorCode::Failed,
            "Could not confirm this computer's account link.",
            "sigo status",
        ));
    };

    let step = with_device_session(&service, " to unlink this computer", output, |bearer| {
        let state_dir = state_dir.clone();
        let service = service.clone();
        let link = link.clone();
        let environment_id = environment_id.clone();
        let generation = generation.clone();
        async move {
            let client = ServiceClient::new(service).map_err(|_| {
                CliError::new(
                    ErrorCode::Failed,
                    "Could not confirm this computer's account link.",
                    "sigo status",
                )
            })?;
            let session = client
                .get_session(bearer.expose_secret())
                .await
                .ok()
                .flatten()
                .ok_or_else(|| {
                    CliError::new(
                        ErrorCode::Failed,
                        "Could not confirm this computer's account link.",
                        "sigo status",
                    )
                })?;
            if session.user.id != link.account_id {
                return Ok(LocalUnlinkStep::WrongAccount);
            }
            let _lock = acquire_account_link_lock(&state_dir).await.map_err(|_| {
                CliError::new(
                    ErrorCode::Failed,
                    "Could not confirm this computer's account link.",
                    "sigo status",
                )
            })?;
            let current = read_local_account_link(&state_dir).await;
            let Some(current) =
                current.filter(|c| c.service == link.service && c.account_id == link.account_id)
            else {
                return Ok(LocalUnlinkStep::LinkChanged);
            };
            match client
                .unlink_environment(bearer.expose_secret(), &environment_id, &generation)
                .await
            {
                Ok(()) => {
                    let _ = mark_local_account_link_ended(
                        &state_dir,
                        &current,
                        EndedLink::now(LinkEnd::Unlinked),
                    )
                    .await;
                    Ok(LocalUnlinkStep::Unlinked)
                }
                Err(ServiceError::PreconditionFailed) => Ok(LocalUnlinkStep::LinkChanged),
                Err(_) => Err(CliError::new(
                    ErrorCode::Failed,
                    "Could not confirm this computer's account link.",
                    "sigo status",
                )),
            }
        }
    })
    .await?;

    match step {
        DeviceSessionOutcome::Completed(LocalUnlinkStep::Unlinked) => {
            notify_daemon_refresh_link_best_effort(&state_dir).await;
            output.result(
                &UnlinkRecord {
                    record_type: "unlink",
                },
                "This computer is unlinked. Run sigo device list to manage trusted devices.",
            );
            Ok(())
        }
        DeviceSessionOutcome::Completed(LocalUnlinkStep::WrongAccount) => Err(CliError::new(
            ErrorCode::AccountMismatch,
            "Sign in with the account linked to this computer and run sigo unlink again.",
            "sigo unlink",
        )),
        DeviceSessionOutcome::Completed(LocalUnlinkStep::LinkChanged) => Err(CliError::new(
            ErrorCode::Failed,
            "This computer's account link changed. Run sigo unlink again to confirm the new link.",
            "sigo unlink",
        )),
        DeviceSessionOutcome::Denied => Err(CliError::new(
            ErrorCode::Failed,
            "Unlinking was denied.",
            "sigo unlink",
        )),
        DeviceSessionOutcome::Expired => Err(CliError::new(
            ErrorCode::Failed,
            "Device code expired.",
            "sigo unlink",
        )),
    }
}
