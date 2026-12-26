//! Host daemon, local Computer and core lifecycle probes.

use super::{AutomationDeps, RpcResponse, rpc_shell_error, shell_response};
use crate::workbench::WorkbenchManager;
use serde_json::{Value, json};
use sigo_environment_client::{CoreDisconnectCause, CoreHealthEvent, CorePowerEvent};

pub(super) async fn dispatch(
    id: Value,
    method: &str,
    params: &Value,
    deps: &AutomationDeps,
) -> RpcResponse {
    let computer = &deps.computer;
    let workbench = &deps.workbench;
    match method {
        "daemon.hello" => shell_response(
            id,
            workbench
                .daemon_hello()
                .await
                .map(|value| WorkbenchManager::hello_to_json(&value)),
        ),
        "daemon.status" => shell_response(
            id,
            workbench
                .daemon_status()
                .await
                .map(|value| WorkbenchManager::status_to_json(&value)),
        ),
        "daemon.diagnostics" => shell_response(
            id,
            workbench
                .daemon_diagnostics()
                .await
                .map(|value| WorkbenchManager::diagnostics_to_json(&value)),
        ),
        "daemon.catalog" => shell_response(
            id,
            workbench
                .daemon_catalog()
                .await
                .map(|value| WorkbenchManager::catalog_to_json(&value)),
        ),
        "daemon.socketInfo" => match workbench.daemon_socket_info() {
            Ok(ep) => RpcResponse::ok(
                id,
                json!({
                    "path": ep.path.to_string_lossy(),
                    "isFallback": ep.is_fallback,
                }),
            ),
            Err(err) => rpc_shell_error(id, &err),
        },
        "daemon.prepareRestart" => {
            let next_executable = params
                .get("nextExecutable")
                .and_then(Value::as_str)
                .map(str::to_owned);
            match computer.prepare_restart(next_executable).await {
                Ok(info) => RpcResponse::ok(
                    id,
                    json!({
                        "newPid": info.new_pid,
                        "transferredStreams": info.transferred_streams,
                        "listenerInherited": info.listener_inherited,
                    }),
                ),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "daemon.processInfo" => RpcResponse::ok(id, json!(computer.process_info())),
        "daemon.hostStatus" => match computer.get_host_daemon_status().await {
            Ok(status) => RpcResponse::ok(
                id,
                json!({
                    "host": status.host,
                    "pid": status.pid,
                    "startedAtMs": status.started_at_ms,
                    "appVersion": status.app_version,
                }),
            ),
            Err(err) => rpc_shell_error(id, &err),
        },
        "computer.snapshot" => RpcResponse::ok(id, json!(computer.snapshot())),
        "computer.sync" => shell_response(id, computer.sync_from_environment().await),
        "computer.degraded" => {
            let modules: Vec<Value> = computer
                .degraded_modules()
                .into_iter()
                .map(|m| {
                    json!({
                        "module": m.module,
                        "code": m.code,
                        "message": m.message,
                        "recoveryAction": m.recovery_action,
                    })
                })
                .collect();
            RpcResponse::ok(id, json!({ "modules": modules }))
        }
        "computer.interruptionNotices" => {
            RpcResponse::ok(id, json!({ "notices": computer.interruption_notices() }))
        }
        "computer.clearInterruptionNotices" => {
            computer.clear_interruption_notices().await;
            RpcResponse::ok(id, json!({ "ok": true }))
        }
        "computer.turnOff" => RpcResponse::ok(id, json!(computer.turn_off().await)),
        "computer.turnOn" => RpcResponse::ok(id, json!(computer.turn_on().await)),
        "computer.removeSigo" => RpcResponse::ok(id, json!(computer.remove_sigo().await)),
        "computer.retryCore" => shell_response(id, computer.retry_core_connection().await),
        "computer.activateWindow" => RpcResponse::ok(id, json!(computer.activate_window().await)),
        "computer.closeWindow" => RpcResponse::ok(id, json!(computer.close_window().await)),
        "core.localEnvironment" => match computer.get_local_environment().await {
            Ok(env_info) => {
                RpcResponse::ok(id, json!({ "id": env_info.id, "name": env_info.name }))
            }
            Err(err) => rpc_shell_error(id, &err),
        },
        "core.state" => match computer.get_core_state().await {
            Ok(state) => RpcResponse::ok(
                id,
                json!({
                    "current": {
                        "source": {
                            "kind": state.current.source.kind,
                            "sockets": state.current.source.sockets,
                        },
                        "state": state.current.state,
                        "coreIds": state.current.core_ids,
                    },
                    "candidates": state.candidates.into_iter().map(|c| json!({
                        "socket": c.socket,
                        "state": c.state,
                        "coreId": c.core_id,
                        "terminals": c.terminals,
                    })).collect::<Vec<_>>(),
                }),
            ),
            Err(err) => rpc_shell_error(id, &err),
        },
        "core.select" => {
            let Some(socket) = params.get("socket").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: socket", None);
            };
            match computer.select_core(socket).await {
                Ok(outcome) => RpcResponse::ok(id, json!({ "outcome": outcome.label() })),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "core.log" => match computer.get_core_log().await {
            Ok(entries) => RpcResponse::ok(
                id,
                json!({ "entries": crate::core_log::core_log_entries(entries) }),
            ),
            Err(err) => rpc_shell_error(id, &err),
        },
        "core.power" => {
            let event_str = params.get("event").and_then(Value::as_str).unwrap_or("");
            let event = match event_str {
                "suspend" => CorePowerEvent::Suspend,
                "resume" => CorePowerEvent::Resume,
                _ => {
                    return RpcResponse::err(
                        id,
                        -32602,
                        "event must be \"suspend\" or \"resume\"",
                        None,
                    );
                }
            };
            let at_ms = params.get("atMs").and_then(Value::as_i64);
            match computer.report_power(event, at_ms).await {
                Ok(report) => RpcResponse::ok(
                    id,
                    json!({ "ok": report.ok, "state": report.state.label() }),
                ),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "core.advanceEvent" => {
            let kind = params.get("event").and_then(Value::as_str).unwrap_or("");
            let core_event = match kind {
                "disconnect" => CoreHealthEvent::CoreDisconnected {
                    cause: CoreDisconnectCause::CoreUnreachable,
                },
                "tick" => CoreHealthEvent::Tick,
                "retry" => CoreHealthEvent::RetryRequested,
                "reachable" => CoreHealthEvent::CoreReachable,
                "notFound" => CoreHealthEvent::CoreNotFound,
                "directoryTimeout" => CoreHealthEvent::DirectoryTimeout,
                "directoryRecovered" => CoreHealthEvent::DirectoryRecovered,
                _ => {
                    return RpcResponse::err(id, -32602, "unknown core health event", None);
                }
            };
            shell_response(id, computer.advance_core_health_event(core_event).await)
        }
        "app.quit" => {
            computer.request_quit().await;
            RpcResponse::ok(id, json!({ "ok": true }))
        }
        _ => RpcResponse::unknown(id, method),
    }
}
