//! Hidden internal `--internal-runtime` entrypoint invoked on demand by `sigo-daemon` (ADR-0072).

use std::path::PathBuf;

use crate::RuntimeHostConfig;

/// Parses `--state-dir`, `--environment-id`, optional `--environment-name`, and `--fd` and runs
/// the on-demand Runtime host process until drained, parent-closed, or signalled.
///
/// Exit codes follow ADR-0068:
/// - `0`: clean idle drain / parent disconnect / signal shutdown.
/// - `2`: invalid internal invocation arguments (fatal config).
/// - `1`: runtime/store error (restartable failure).
pub fn run_internal_runtime(args: &[String]) -> i32 {
    let mut state_dir: Option<PathBuf> = None;
    let mut environment_id: Option<sigo_types::id::EnvironmentId> = None;
    let mut environment_name: Option<String> = None;
    let mut fd: Option<i32> = None;

    let mut i = 0;
    while let Some(arg) = args.get(i) {
        match arg.as_str() {
            "--state-dir" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    state_dir = Some(PathBuf::from(val));
                } else {
                    return 2;
                }
            }
            "--environment-id" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    let Ok(id) = val.parse() else { return 2 };
                    environment_id = Some(id);
                } else {
                    return 2;
                }
            }
            "--environment-name" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    environment_name = Some(val.clone());
                } else {
                    return 2;
                }
            }
            "--fd" => {
                i += 1;
                let Some(parsed) = args.get(i).and_then(|v| v.parse::<i32>().ok()) else {
                    return 2;
                };
                fd = Some(parsed);
            }
            _ => return 2,
        }
        i += 1;
    }

    let (Some(state_dir), Some(environment_id), Some(fd)) = (state_dir, environment_id, fd) else {
        return 2;
    };

    #[cfg(unix)]
    {
        // A Runtime that cannot write its log still serves Bots.
        let _ = sigo_host_core::init_runtime_logging(&state_dir);

        let Ok(rt) = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .max_blocking_threads(2)
            .enable_all()
            .build()
        else {
            return 1;
        };

        let config = RuntimeHostConfig {
            state_dir,
            environment_id,
            environment_name,
        };

        match rt.block_on(crate::serve_runtime_inherited_fd(fd, config)) {
            Ok(()) => 0,
            Err(_) => 1,
        }
    }
    #[cfg(not(unix))]
    {
        let _ = (state_dir, environment_id, environment_name, fd);
        2
    }
}
