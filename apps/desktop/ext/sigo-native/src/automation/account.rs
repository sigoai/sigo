//! Account and user confirmation methods on the automation socket.

use super::{RpcResponse, rpc_shell_error};
use crate::account::{AccountController, SensitiveActionRequest};
use serde_json::{Value, json};
use sigo_account_client::ConfirmationDecision;

pub(super) async fn dispatch(
    id: Value,
    method: &str,
    params: Value,
    account: &AccountController,
) -> RpcResponse {
    match method {
        "account.snapshot" => RpcResponse::ok(id, json!(account.snapshot())),
        "account.signIn" => handle_account_sign_in(id, account).await,
        "account.openBrowserAgain" => match account.open_browser_again().await {
            Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
            Err(err) => rpc_shell_error(id, &err),
        },
        "account.cancelSignIn" => RpcResponse::ok(id, json!(account.cancel_sign_in().await)),
        "account.signOut" => {
            let reason = params
                .get("reason")
                .and_then(Value::as_str)
                .unwrap_or("user_action");
            match account.sign_out(reason).await {
                Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "account.mintJwt" => {
            let force_refresh = params
                .get("forceRefresh")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            match account.mint_account_jwt(force_refresh).await {
                Ok(jwt) => RpcResponse::ok(id, json!(jwt)),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "account.sensitiveAction" => handle_account_sensitive_action(id, params, account).await,
        "account.bridgeFrame" => handle_account_bridge_frame(id, params, account).await,
        "account.signOutEvents" => {
            RpcResponse::ok(id, json!({ "events": account.sign_out_events() }))
        }
        "account.refreshLinkedNotice" => {
            RpcResponse::ok(id, json!(account.refresh_linked_notice().await))
        }
        "account.switchServiceOrigin" => {
            let Some(address) = params.get("address").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: address", None);
            };
            match account.switch_service_origin(address).await {
                Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "account.useOfficialServer" => match account.use_official_service().await {
            Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
            Err(err) => rpc_shell_error(id, &err),
        },
        "account.clearServiceSwitchError" => match account.clear_service_switch_error() {
            Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
            Err(err) => rpc_shell_error(id, &err),
        },
        "test.confirmDialog.list" => {
            RpcResponse::ok(id, json!({ "dialogs": account.confirmation().records() }))
        }
        "test.confirmDialog.setAnswer" => handle_set_confirm_answer(id, &params, account),
        "test.confirmDialog.answer" => handle_answer_confirm_dialog(id, &params, account),
        other => RpcResponse::err(id, -32601, format!("unknown method: {other}"), None),
    }
}

async fn handle_account_sign_in(id: Value, account: &AccountController) -> RpcResponse {
    match account.begin_sign_in().await {
        Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
        Err(err) => rpc_shell_error(id, &err),
    }
}

async fn handle_account_sensitive_action(
    id: Value,
    params: Value,
    account: &AccountController,
) -> RpcResponse {
    let action_value = params.get("action").cloned().unwrap_or(params);
    let request: SensitiveActionRequest = match serde_json::from_value(action_value) {
        Ok(req) => req,
        Err(err) => {
            return RpcResponse::err(id, -32602, format!("invalid sensitive action: {err}"), None);
        }
    };
    match account.execute_sensitive_action(request).await {
        Ok(result) => RpcResponse::ok(id, sensitive_action_json(result)),
        Err(err) => rpc_shell_error(id, &err),
    }
}

// The automation wire contract is independent of NSH. Keep its tagged result shape.
fn sensitive_action_json(result: sigo_account_client::SensitiveActionResult) -> Value {
    use sigo_account_client::SensitiveActionResult;
    use sigo_service_client::{DeleteUserOutcome, EnvironmentLinkOutcome};

    match result {
        SensitiveActionResult::CreatedPersonalAccessToken(pat) => json!({
            "kind": "createdPersonalAccessToken",
            "id": pat.id,
            "name": pat.name,
            "displayPrefix": pat.display_prefix,
            "expiresAt": pat.expires_at,
            "createdAt": pat.created_at,
            "token": pat.token.expose_secret(),
        }),
        SensitiveActionResult::EnvironmentLinked {
            environment_id,
            outcome,
        } => json!({
            "kind": "environmentLinked",
            "environmentId": environment_id,
            "outcome": match outcome {
                EnvironmentLinkOutcome::Linked { .. } => "linked",
                EnvironmentLinkOutcome::QuotaReached { .. } => "quota_reached",
                EnvironmentLinkOutcome::EnvironmentTaken { .. } => "environment_taken",
                EnvironmentLinkOutcome::ComputerActive { .. } => "computer_active",
                EnvironmentLinkOutcome::UnlinkPending => "unlink_pending",
                EnvironmentLinkOutcome::LinkPending => "link_pending",
            },
        }),
        SensitiveActionResult::DeviceCodeDecided {
            user_code,
            approved,
        } => json!({
            "kind": "deviceCodeDecided",
            "userCode": user_code,
            "approved": approved,
        }),
        SensitiveActionResult::AddDeviceLoginIssued(issued) => json!({
            "kind": "addDeviceLoginIssued",
            "token": issued.token.expose_secret(),
            "expiresAt": issued.expires_at,
        }),
        SensitiveActionResult::AddDeviceLoginCancelled => json!({
            "kind": "addDeviceLoginCancelled",
        }),
        SensitiveActionResult::AccountDeletion(outcome) => json!({
            "kind": "accountDeletion",
            "outcome": match outcome {
                DeleteUserOutcome::Deleted => "deleted",
                DeleteUserOutcome::OwnedWorkspacesRequireAction(_) => "owned_workspaces_require_action",
                DeleteUserOutcome::StaleSession => "stale_session",
                DeleteUserOutcome::AppleRevokeFailed => "apple_revoke_failed",
            },
        }),
    }
}

async fn handle_account_bridge_frame(
    id: Value,
    params: Value,
    account: &AccountController,
) -> RpcResponse {
    let Some(frame_b64) = params.get("frameBase64").and_then(Value::as_str) else {
        return RpcResponse::err(id, -32602, "missing string param: frameBase64", None);
    };
    match account.dispatch_bridge_frame_b64(frame_b64).await {
        Ok(reply_b64) => RpcResponse::ok(id, json!({ "frameBase64": reply_b64 })),
        Err(err) => rpc_shell_error(id, &err),
    }
}

fn handle_set_confirm_answer(
    id: Value,
    params: &Value,
    account: &AccountController,
) -> RpcResponse {
    let answer = params.get("answer");
    let decision = match answer {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if s == "confirm" => Some(ConfirmationDecision::Confirmed),
        Some(Value::String(s)) if s == "cancel" => Some(ConfirmationDecision::Cancelled),
        _ => {
            return RpcResponse::err(
                id,
                -32602,
                "answer must be \"confirm\", \"cancel\", or null",
                None,
            );
        }
    };
    match account
        .confirmation()
        .set_auto_answer(decision)
        .map_err(crate::account::map_account_error)
    {
        Ok(()) => RpcResponse::ok(id, json!({ "ok": true })),
        Err(err) => rpc_shell_error(id, &err),
    }
}

fn handle_answer_confirm_dialog(
    id: Value,
    params: &Value,
    account: &AccountController,
) -> RpcResponse {
    let Some(answer) = params.get("answer").and_then(Value::as_str) else {
        return RpcResponse::err(id, -32602, "missing string param: answer", None);
    };
    let confirmed = match answer {
        "confirm" => true,
        "cancel" => false,
        _ => {
            return RpcResponse::err(id, -32602, "answer must be \"confirm\" or \"cancel\"", None);
        }
    };
    let expected_id = params.get("id").and_then(Value::as_u64);
    match account.resolve_confirmation(expected_id, confirmed) {
        Ok(record) => RpcResponse::ok(id, json!({ "dialog": record })),
        Err(err) => rpc_shell_error(id, &err),
    }
}
