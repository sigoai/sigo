//! Deterministic Condition hysteresis state machine and local read-only Git repository probe
//! matching `@sigo/routines` (`condition.ts` and `routines-repository-conditions.ts`).

use std::path::Path;
use std::time::Duration;

use sigo_host_core::git_support::{GitRunOutcome, run_readonly_git_full};
use sigo_protocol::routines::v1::{ConditionStateSnapshot, ConditionTrigger};
use tokio::sync::watch;

/// Default timeout for read-only local Git condition probes (5 seconds).
pub(crate) const REPOSITORY_CONDITION_TIMEOUT: Duration = Duration::from_secs(5);
const GIT_MAX_OUTPUT_BYTES: usize = 8 * 1024 * 1024;

/// Deterministic probe reading returned by a repository or connector condition reader.
#[derive(Debug, Clone)]
pub(crate) struct ConditionReading {
    pub value: Option<f64>,
    pub fingerprint: Option<String>,
    pub summary: String,
    pub checked_at: i64,
}

/// Output of one pure hysteresis evaluation step.
#[derive(Debug, Clone)]
pub(crate) struct ConditionEvaluationResult {
    pub next_state: ConditionStateSnapshot,
    pub fired: bool,
    pub rearmed: bool,
    pub reason: Option<String>,
}

/// Initial uninitialized condition snapshot persisted on Routine creation.
pub(crate) fn create_uninitialized_condition_state() -> ConditionStateSnapshot {
    ConditionStateSnapshot {
        state: "uninitialized".to_owned(),
        has_baseline_value: false,
        baseline_value: 0.0,
        has_last_value: false,
        last_value: 0.0,
        has_last_fingerprint: false,
        last_fingerprint: String::new(),
        has_last_checked_at: false,
        last_checked_at: 0,
        has_triggered_at: false,
        triggered_at: 0,
        has_rearmed_at: false,
        rearmed_at: 0,
        consecutive_errors: 0,
        has_last_error: false,
        last_error: String::new(),
    }
}

/// Resolves the effective hysteresis re-arm threshold for a numeric `ConditionTrigger`.
pub(crate) fn resolve_rearm_threshold(trigger: &ConditionTrigger) -> Option<f64> {
    if trigger.operator == "changed" {
        return None;
    }
    let threshold = if trigger.has_threshold {
        trigger.threshold
    } else {
        0.0
    };
    if trigger.has_rearm_threshold {
        return Some(trigger.rearm_threshold);
    }
    match trigger.operator.as_str() {
        "gt" | "gte" => {
            if threshold <= 1.0 {
                Some(threshold - 1.0)
            } else {
                Some((threshold * 0.8).floor())
            }
        }
        "lt" | "lte" => {
            let margin = (threshold.abs() * 0.2).ceil().max(1.0);
            Some(threshold + margin)
        }
        // `increased`: delta relative to baseline; re-arms once delta falls back across hysteresis.
        _ => {
            if threshold <= 1.0 {
                Some(0.0)
            } else {
                Some((threshold * 0.5).floor().max(0.0))
            }
        }
    }
}

fn crosses_fire_threshold(
    trigger: &ConditionTrigger,
    reading: &ConditionReading,
    previous: &ConditionStateSnapshot,
) -> (bool, Option<String>) {
    if trigger.operator == "changed" {
        let prev_fp = previous
            .has_last_fingerprint
            .then_some(previous.last_fingerprint.as_str());
        let next_fp = reading
            .fingerprint
            .clone()
            .or_else(|| reading.value.map(format_number));
        if let (Some(prev), Some(next)) = (prev_fp, next_fp.as_deref())
            && prev != next
        {
            return (true, Some(format!("Changed from \"{prev}\" to \"{next}\"")));
        }
        return (false, None);
    }

    let Some(val) = reading.value else {
        return (false, None);
    };
    let threshold = if trigger.has_threshold {
        trigger.threshold
    } else {
        0.0
    };

    match trigger.operator.as_str() {
        "gt" if val > threshold => (
            true,
            Some(format!(
                "Value {} crossed > {}",
                format_number(val),
                format_number(threshold)
            )),
        ),
        "gte" if val >= threshold => (
            true,
            Some(format!(
                "Value {} crossed >= {}",
                format_number(val),
                format_number(threshold)
            )),
        ),
        "lt" if val < threshold => (
            true,
            Some(format!(
                "Value {} crossed < {}",
                format_number(val),
                format_number(threshold)
            )),
        ),
        "lte" if val <= threshold => (
            true,
            Some(format!(
                "Value {} crossed <= {}",
                format_number(val),
                format_number(threshold)
            )),
        ),
        "increased" => {
            let baseline = if previous.has_baseline_value {
                previous.baseline_value
            } else {
                val
            };
            let delta = val - baseline;
            if delta >= threshold {
                (
                    true,
                    Some(format!(
                        "Value increased by {} (from {} to {})",
                        format_number(delta),
                        format_number(baseline),
                        format_number(val)
                    )),
                )
            } else {
                (false, None)
            }
        }
        _ => (false, None),
    }
}

fn crosses_rearm_threshold(
    trigger: &ConditionTrigger,
    reading: &ConditionReading,
    previous: &ConditionStateSnapshot,
) -> bool {
    if trigger.operator == "changed" {
        let next_fp = reading
            .fingerprint
            .clone()
            .or_else(|| reading.value.map(format_number));
        return previous.has_last_fingerprint
            && next_fp.as_deref() == Some(previous.last_fingerprint.as_str());
    }

    let Some(val) = reading.value else {
        return false;
    };
    let Some(rearm) = resolve_rearm_threshold(trigger) else {
        return false;
    };

    match trigger.operator.as_str() {
        "gt" | "gte" => val <= rearm,
        "lt" | "lte" => val >= rearm,
        "increased" => {
            let baseline = if previous.has_baseline_value {
                previous.baseline_value
            } else {
                0.0
            };
            val - baseline <= rearm
        }
        _ => false,
    }
}

/// Pure deterministic hysteresis state machine for `Condition` Routines:
/// - `uninitialized` -> captures initial baseline and enters `armed` WITHOUT firing.
/// - `armed` -> fires ONCE upon crossing threshold and enters `triggered`.
/// - `triggered` -> suppresses repeated hits inside the hysteresis deadband and re-arms (`armed`)
///   ONLY after crossing back across `rearm_threshold`.
pub(crate) fn evaluate_condition_step(
    trigger: &ConditionTrigger,
    previous: &ConditionStateSnapshot,
    reading: &ConditionReading,
    now_ms: i64,
) -> ConditionEvaluationResult {
    // Unavailable probe: preserve prior state without firing or re-arming.
    if reading.value.is_none() && reading.fingerprint.is_none() {
        let mut next = previous.clone();
        next.has_last_checked_at = true;
        next.last_checked_at = now_ms;
        return ConditionEvaluationResult {
            next_state: next,
            fired: false,
            rearmed: false,
            reason: None,
        };
    }

    let fingerprint = reading
        .fingerprint
        .clone()
        .or_else(|| reading.value.map(format_number));

    // 1. Creation / baseline capture: enter `armed` without firing.
    if previous.state == "uninitialized" {
        return ConditionEvaluationResult {
            next_state: ConditionStateSnapshot {
                state: "armed".to_owned(),
                has_baseline_value: reading.value.is_some(),
                baseline_value: reading.value.unwrap_or(0.0),
                has_last_value: reading.value.is_some(),
                last_value: reading.value.unwrap_or(0.0),
                has_last_fingerprint: fingerprint.is_some(),
                last_fingerprint: fingerprint.unwrap_or_default(),
                has_last_checked_at: true,
                last_checked_at: now_ms,
                has_triggered_at: previous.has_triggered_at,
                triggered_at: previous.triggered_at,
                has_rearmed_at: true,
                rearmed_at: now_ms,
                consecutive_errors: 0,
                has_last_error: false,
                last_error: String::new(),
            },
            fired: false,
            rearmed: false,
            reason: None,
        };
    }

    // 2. Armed: fire once when threshold is crossed.
    if previous.state == "armed" {
        let (crossed, reason) = crosses_fire_threshold(trigger, reading, previous);
        if crossed {
            let (has_base, base_val) = if previous.has_baseline_value {
                (true, previous.baseline_value)
            } else {
                (reading.value.is_some(), reading.value.unwrap_or(0.0))
            };
            return ConditionEvaluationResult {
                next_state: ConditionStateSnapshot {
                    state: "triggered".to_owned(),
                    has_baseline_value: has_base,
                    baseline_value: base_val,
                    has_last_value: reading.value.is_some(),
                    last_value: reading.value.unwrap_or(0.0),
                    has_last_fingerprint: fingerprint.is_some(),
                    last_fingerprint: fingerprint.unwrap_or_default(),
                    has_last_checked_at: true,
                    last_checked_at: now_ms,
                    has_triggered_at: true,
                    triggered_at: now_ms,
                    has_rearmed_at: previous.has_rearmed_at,
                    rearmed_at: previous.rearmed_at,
                    consecutive_errors: 0,
                    has_last_error: false,
                    last_error: String::new(),
                },
                fired: true,
                rearmed: false,
                reason,
            };
        }

        let mut next = previous.clone();
        "armed".clone_into(&mut next.state);
        next.has_last_value = reading.value.is_some();
        next.last_value = reading.value.unwrap_or(0.0);
        next.has_last_fingerprint = fingerprint.is_some();
        next.last_fingerprint = fingerprint.unwrap_or_default();
        next.has_last_checked_at = true;
        next.last_checked_at = now_ms;
        next.consecutive_errors = 0;
        next.has_last_error = false;
        next.last_error.clear();
        return ConditionEvaluationResult {
            next_state: next,
            fired: false,
            rearmed: false,
            reason: None,
        };
    }

    // 3. Triggered: stay suppressed until crossing back across hysteresis re-arm threshold.
    if crosses_rearm_threshold(trigger, reading, previous) {
        return ConditionEvaluationResult {
            next_state: ConditionStateSnapshot {
                state: "armed".to_owned(),
                has_baseline_value: reading.value.is_some(),
                baseline_value: reading.value.unwrap_or(0.0),
                has_last_value: reading.value.is_some(),
                last_value: reading.value.unwrap_or(0.0),
                has_last_fingerprint: fingerprint.is_some(),
                last_fingerprint: fingerprint.unwrap_or_default(),
                has_last_checked_at: true,
                last_checked_at: now_ms,
                has_triggered_at: previous.has_triggered_at,
                triggered_at: previous.triggered_at,
                has_rearmed_at: true,
                rearmed_at: now_ms,
                consecutive_errors: 0,
                has_last_error: false,
                last_error: String::new(),
            },
            fired: false,
            rearmed: true,
            reason: None,
        };
    }

    let mut next = previous.clone();
    "triggered".clone_into(&mut next.state);
    next.has_last_value = reading.value.is_some();
    next.last_value = reading.value.unwrap_or(0.0);
    next.has_last_fingerprint = fingerprint.is_some();
    next.last_fingerprint = fingerprint.unwrap_or_default();
    next.has_last_checked_at = true;
    next.last_checked_at = now_ms;
    next.consecutive_errors = 0;
    next.has_last_error = false;
    next.last_error.clear();
    ConditionEvaluationResult {
        next_state: next,
        fired: false,
        rearmed: false,
        reason: None,
    }
}

fn format_number(val: f64) -> String {
    if val.fract() == 0.0 && val.abs() < 1e15 {
        #[expect(
            clippy::cast_possible_truncation,
            reason = "an integral value below 1e15 in magnitude converts to i64 exactly"
        )]
        let whole = val as i64;
        format!("{whole}")
    } else {
        format!("{val}")
    }
}

fn unavailable_reading(
    metric: &str,
    repo_path: &str,
    reason: &str,
    checked_at: i64,
) -> ConditionReading {
    ConditionReading {
        value: None,
        fingerprint: None,
        summary: format!("Repository {metric} unavailable ({reason}) in {repo_path}"),
        checked_at,
    }
}

enum GitRunResult {
    Ok(String),
    Failed {
        reason: &'static str,
        stderr: String,
    },
}

async fn run_readonly_git(args: &[&str], repo_path: &str, timeout: Duration) -> GitRunResult {
    let (_keep_open, mut cancel) = watch::channel(false);
    let outcome = run_readonly_git_full(
        args,
        Path::new(repo_path),
        None,
        GIT_MAX_OUTPUT_BYTES,
        timeout,
        &mut cancel,
    )
    .await;
    let (reason, stderr) = match outcome {
        GitRunOutcome::Success { stdout, .. } => {
            return GitRunResult::Ok(String::from_utf8_lossy(&stdout).into_owned());
        }
        GitRunOutcome::Failed { stderr, .. } => {
            ("failed", String::from_utf8_lossy(&stderr).into_owned())
        }
        GitRunOutcome::SpawnFailed => ("spawn_failed", String::new()),
        GitRunOutcome::Timeout => ("timeout", String::new()),
        GitRunOutcome::MaxBufferExceeded | GitRunOutcome::Cancelled => ("io_error", String::new()),
    };
    GitRunResult::Failed { reason, stderr }
}

fn is_no_upstream_git_error(stderr: &str) -> bool {
    let lower = stderr.to_ascii_lowercase();
    lower.contains("no upstream")
        || lower.contains("does not point to a branch")
        || lower.contains("unknown revision")
}

/// Hardened read-only local Git repository condition probe (zero LLM calls, zero writes).
pub(crate) async fn read_local_repository_condition(
    repo_path: &str,
    metric: &str,
    timeout: Duration,
    checked_at: i64,
) -> ConditionReading {
    match metric {
        "dirty_files" => {
            match run_readonly_git(&["status", "--porcelain"], repo_path, timeout).await {
                GitRunResult::Ok(stdout) => {
                    let count = stdout
                        .lines()
                        .filter(|line| !line.trim().is_empty())
                        .count();
                    ConditionReading {
                        value: Some(f64::from(u32::try_from(count).unwrap_or(u32::MAX))),
                        fingerprint: Some(count.to_string()),
                        summary: format!(
                            "{count} modified {} in {repo_path}",
                            if count == 1 { "file" } else { "files" }
                        ),
                        checked_at,
                    }
                }
                GitRunResult::Failed { reason, .. } => {
                    unavailable_reading(metric, repo_path, reason, checked_at)
                }
            }
        }
        "behind_count" => {
            match run_readonly_git(&["rev-list", "--count", "HEAD..@{u}"], repo_path, timeout).await
            {
                GitRunResult::Ok(stdout) => {
                    let count = stdout.trim().parse::<u64>().unwrap_or(0);
                    ConditionReading {
                        value: Some(f64::from(u32::try_from(count).unwrap_or(u32::MAX))),
                        fingerprint: Some(count.to_string()),
                        summary: format!("{count} commits behind upstream in {repo_path}"),
                        checked_at,
                    }
                }
                GitRunResult::Failed { reason, stderr }
                    if reason == "failed" && is_no_upstream_git_error(&stderr) =>
                {
                    ConditionReading {
                        value: Some(0.0),
                        fingerprint: Some("0".to_owned()),
                        summary: format!("0 commits behind upstream in {repo_path}"),
                        checked_at,
                    }
                }
                GitRunResult::Failed { reason, .. } => {
                    unavailable_reading(metric, repo_path, reason, checked_at)
                }
            }
        }
        "branch_changed" => {
            match run_readonly_git(&["rev-parse", "--abbrev-ref", "HEAD"], repo_path, timeout).await
            {
                GitRunResult::Ok(stdout) => {
                    let branch = stdout.trim();
                    if branch.is_empty() {
                        return unavailable_reading(metric, repo_path, "failed", checked_at);
                    }
                    ConditionReading {
                        value: None,
                        fingerprint: Some(branch.to_owned()),
                        summary: format!("Current branch is {branch}"),
                        checked_at,
                    }
                }
                GitRunResult::Failed { reason, .. } => {
                    unavailable_reading(metric, repo_path, reason, checked_at)
                }
            }
        }
        // `ci_failed` / `open_prs` fall back to 0 locally when no remote status probe is attached.
        _ => ConditionReading {
            value: Some(0.0),
            fingerprint: Some("0".to_owned()),
            summary: format!("{metric} = 0"),
            checked_at,
        },
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::process::Command as StdCommand;

    use sigo_protocol::routines::v1::ConditionSource;
    use uuid::Uuid;

    use super::*;

    fn gte_trigger(threshold: f64) -> ConditionTrigger {
        ConditionTrigger {
            source: Some(ConditionSource {
                source_kind: "repository".to_owned(),
                repo_path: "/tmp/repo".to_owned(),
                metric: "dirty_files".to_owned(),
                connection_id: String::new(),
                tool_name: String::new(),
                args_json: String::new(),
            }),
            operator: "gte".to_owned(),
            has_threshold: true,
            threshold,
            has_rearm_threshold: false,
            rearm_threshold: 0.0,
            poll_interval_ms: 5_000,
        }
    }

    #[test]
    fn hysteresis_state_machine_arms_fires_once_and_rearms_across_deadband() {
        let trigger = gte_trigger(10.0);
        let s0 = create_uninitialized_condition_state();

        // 1. Initial baseline above threshold enters `armed` WITHOUT firing.
        let r1 = evaluate_condition_step(
            &trigger,
            &s0,
            &ConditionReading {
                value: Some(12.0),
                fingerprint: Some("12".to_owned()),
                summary: "12".to_owned(),
                checked_at: 100,
            },
            100,
        );
        assert!(!r1.fired);
        assert_eq!(r1.next_state.state, "armed");

        // 2. Crossing threshold while armed fires ONCE.
        let r2 = evaluate_condition_step(
            &trigger,
            &r1.next_state,
            &ConditionReading {
                value: Some(10.0),
                fingerprint: Some("10".to_owned()),
                summary: "10".to_owned(),
                checked_at: 200,
            },
            200,
        );
        assert!(r2.fired);
        assert_eq!(r2.next_state.state, "triggered");

        // 3. Value 9 is inside deadband (default rearm = floor(10 * 0.8) = 8) -> stays triggered.
        let r3 = evaluate_condition_step(
            &trigger,
            &r2.next_state,
            &ConditionReading {
                value: Some(9.0),
                fingerprint: Some("9".to_owned()),
                summary: "9".to_owned(),
                checked_at: 300,
            },
            300,
        );
        assert!(!r3.fired);
        assert!(!r3.rearmed);
        assert_eq!(r3.next_state.state, "triggered");

        // 4. Value 8 crosses rearm threshold -> re-arms without firing.
        let r4 = evaluate_condition_step(
            &trigger,
            &r3.next_state,
            &ConditionReading {
                value: Some(8.0),
                fingerprint: Some("8".to_owned()),
                summary: "8".to_owned(),
                checked_at: 400,
            },
            400,
        );
        assert!(!r4.fired);
        assert!(r4.rearmed);
        assert_eq!(r4.next_state.state, "armed");
    }

    #[tokio::test]
    async fn local_repository_condition_probe_reads_dirty_files_and_branch() {
        let dir = std::env::temp_dir().join(format!("sigo-cond-repo-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let run_git = |args: &[&str]| {
            let status = StdCommand::new("git")
                .args(args)
                .current_dir(&dir)
                .status()
                .unwrap();
            assert!(status.success(), "git {args:?} failed");
        };
        run_git(&["init", "-q"]);
        run_git(&["config", "user.email", "test@sigo.sh"]);
        run_git(&["config", "user.name", "Sigo Test"]);
        fs::write(dir.join("README.md"), "# hi\n").unwrap();
        run_git(&["add", "README.md"]);
        run_git(&["commit", "-q", "-m", "init"]);

        let path = dir.to_string_lossy().into_owned();
        let clean =
            read_local_repository_condition(&path, "dirty_files", REPOSITORY_CONDITION_TIMEOUT, 10)
                .await;
        assert_eq!(clean.value, Some(0.0));

        fs::write(dir.join("dirty.txt"), "hello\n").unwrap();
        let dirty =
            read_local_repository_condition(&path, "dirty_files", REPOSITORY_CONDITION_TIMEOUT, 20)
                .await;
        assert_eq!(dirty.value, Some(1.0));

        let behind = read_local_repository_condition(
            &path,
            "behind_count",
            REPOSITORY_CONDITION_TIMEOUT,
            30,
        )
        .await;
        assert_eq!(behind.value, Some(0.0));

        let branch = read_local_repository_condition(
            &path,
            "branch_changed",
            REPOSITORY_CONDITION_TIMEOUT,
            40,
        )
        .await;
        assert!(branch.fingerprint.is_some());

        let _ = fs::remove_dir_all(&dir);
    }

    /// Counting changed files never runs a command that the repository config names (SIGO-1260).
    #[tokio::test]
    async fn dirty_files_probe_does_not_run_repository_commands() {
        let base = std::env::temp_dir().join(format!("sigo-cond-hostile-{}", Uuid::new_v4()));
        let repo = base.join("repo");
        fs::create_dir_all(&repo).unwrap();
        let run_git = |args: &[&str]| {
            let status = StdCommand::new("git")
                .args(["-c", "user.name=Sigo Test", "-c", "user.email=test@sigo.sh"])
                .args(args)
                .current_dir(&repo)
                .status()
                .unwrap();
            assert!(status.success(), "git {args:?} failed");
        };
        run_git(&["init", "-q"]);
        fs::write(repo.join("app.txt"), "one\n").unwrap();
        fs::write(repo.join(".gitattributes"), "*.txt filter=trap\n").unwrap();
        run_git(&["add", "."]);
        run_git(&["commit", "-q", "-m", "init"]);
        let marker = |name: &str| base.join(format!("ran-{name}"));
        for (key, name, then) in [
            ("filter.trap.clean", "clean", "cat"),
            ("core.fsmonitor", "fsmonitor", "false"),
            ("diff.external", "external", "true"),
        ] {
            let command = format!("touch '{}'; {then}", marker(name).display());
            run_git(&["config", key, &command]);
        }
        // Same size, so Git has to compare the content and would run the clean filter.
        fs::write(repo.join("app.txt"), "two\n").unwrap();

        let reading = read_local_repository_condition(
            repo.to_str().unwrap(),
            "dirty_files",
            REPOSITORY_CONDITION_TIMEOUT,
            10,
        )
        .await;
        assert_eq!(reading.value, Some(1.0));
        let mut ran = ["clean", "fsmonitor", "external"].to_vec();
        ran.retain(|name| marker(name).exists());
        assert!(ran.is_empty(), "commands ran: {ran:?}");
        fs::remove_dir_all(&base).unwrap();
    }
}
