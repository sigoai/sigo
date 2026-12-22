use super::*;

// ---------------------------------------------------------------------------
// Local Agent limits (ADR-0053, zero Runtime wakeups)
// ---------------------------------------------------------------------------

pub(super) fn target_login_argv(command: &str) -> Vec<String> {
    vec![
        "/bin/sh".to_owned(),
        "-c".to_owned(),
        r#"exec 4>&1; exec "${SHELL:-/bin/sh}" -l -c "$1" </dev/null >/dev/null 2>&1"#.to_owned(),
        "sigo-agent".to_owned(),
        command.to_owned(),
    ]
}

pub(super) async fn exec_for_limits(
    session: &CoreSession,
    argv: &[String],
    timeout_secs: u32,
) -> Option<String> {
    match session
        .machine_exec(
            argv,
            None,
            None,
            Some(timeout_secs),
            Some(Duration::from_secs(u64::from(timeout_secs) + 5)),
        )
        .await
    {
        Ok(res) if res.code == Some(0) && !res.timed_out && !res.truncated => {
            let decoded = BASE64_STANDARD
                .decode(res.stdout.trim())
                .ok()
                .map(|bytes| String::from_utf8_lossy(&bytes).into_owned());
            decoded.or(Some(res.stdout))
        }
        Ok(_) => None,
        Err(CoreError::Rpc(_)) => {
            // Protocol fixture cores may not implement `machine.exec`; fall back to direct local execution.
            let (program, args) = argv.split_first()?;
            let out = tokio::time::timeout(
                Duration::from_secs(u64::from(timeout_secs)),
                Command::new(program)
                    .args(args)
                    .stdin(Stdio::null())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::null())
                    .kill_on_drop(true)
                    .output(),
            )
            .await
            .ok()?
            .ok()?;
            out.status
                .success()
                .then(|| String::from_utf8_lossy(&out.stdout).into_owned())
        }
        Err(_) => None,
    }
}

pub(super) fn read_agent_limit_files(stdout: &str) -> (ParsedLimitReading, ParsedLimitReading) {
    let sections = split_limit_sections(stdout);
    let mut claude_candidates: Vec<ParsedLimitReading> = Vec::new();
    for key in ["claude", "claude-unreported"] {
        if let Some(text) = sections.get(key)
            && !text.is_empty()
            && let Some(parsed) = read_claude_limit_file(text)
        {
            claude_candidates.push(parsed);
        }
    }
    claude_candidates.sort_by_key(|a| std::cmp::Reverse(reading_reported_at(a)));
    let claude = claude_candidates
        .into_iter()
        .next()
        .unwrap_or(ParsedLimitReading::None);

    let codex = sections
        .get("codex")
        .and_then(|text| text.lines().find(|l| !l.trim().is_empty()))
        .map_or(ParsedLimitReading::None, read_codex_limit_line);

    (claude, codex)
}

pub(super) fn split_limit_sections(stdout: &str) -> HashMap<String, String> {
    let mut found = HashMap::new();
    let delimiter = format!("\n{LIMITS_MARKER}");
    for part in stdout.split(&delimiter).skip(1) {
        if let Some(nl) = part.find('\n') {
            found.insert(part[..nl].to_owned(), part[nl + 1..].to_owned());
        } else {
            found.insert(part.to_owned(), String::new());
        }
    }
    found
}

pub(super) fn read_claude_limit_file(text: &str) -> Option<ParsedLimitReading> {
    let nl = text.find('\n')?;
    let seconds: i64 = text[..nl].trim().parse().ok()?;
    if seconds <= 0 {
        return None;
    }
    let json: Value = serde_json::from_str(&text[nl + 1..]).ok()?;
    let obj = json.as_object()?;
    let reported_at_ms = seconds.saturating_mul(1000);

    let Some(limits) = obj.get("rate_limits").and_then(Value::as_object) else {
        let duration = obj
            .get("cost")
            .and_then(Value::as_object)
            .and_then(|c| c.get("total_api_duration_ms"))
            .and_then(Value::as_f64)
            .unwrap_or(0.0);
        return if duration > 0.0 {
            Some(ParsedLimitReading::Unreported { reported_at_ms })
        } else {
            None
        };
    };

    let mut windows = Vec::new();
    for (kind, key) in [
        (AgentLimitWindowKind::Session, "five_hour"),
        (AgentLimitWindowKind::Weekly, "seven_day"),
    ] {
        if let Some(win) = limits.get(key).and_then(Value::as_object)
            && let Some(used) = win
                .get("used_percentage")
                .and_then(Value::as_f64)
                .filter(|v| v.is_finite())
        {
            let resets_at_ms = win
                .get("resets_at")
                .and_then(Value::as_f64)
                .filter(|v| v.is_finite() && *v > 0.0)
                .map(seconds_to_ms);
            windows.push(ParsedLimitWindow {
                kind,
                label: None,
                used_percent: clamp_percent(used),
                resets_at_ms,
            });
        }
    }
    Some(ParsedLimitReading::Reported {
        reported_at_ms,
        windows,
    })
}

pub(super) fn read_codex_limit_line(line: &str) -> ParsedLimitReading {
    let Ok(json) = serde_json::from_str::<Value>(line) else {
        return ParsedLimitReading::None;
    };
    let Some(obj) = json.as_object() else {
        return ParsedLimitReading::None;
    };
    if obj.get("type").and_then(Value::as_str) != Some("event_msg") {
        return ParsedLimitReading::None;
    }
    let Some(ts_str) = obj.get("timestamp").and_then(Value::as_str) else {
        return ParsedLimitReading::None;
    };
    let Some(reported_at_ms) = parse_rfc3339_ms(ts_str) else {
        return ParsedLimitReading::None;
    };
    let Some(payload) = obj.get("payload").and_then(Value::as_object) else {
        return ParsedLimitReading::None;
    };
    if payload.get("type").and_then(Value::as_str) != Some("token_count") {
        return ParsedLimitReading::None;
    }
    let Some(limits) = payload.get("rate_limits").and_then(Value::as_object) else {
        return ParsedLimitReading::Unreported { reported_at_ms };
    };

    let mut windows = Vec::new();
    for key in ["primary", "secondary"] {
        if let Some(win) = limits.get(key).and_then(Value::as_object)
            && let Some(used) = win
                .get("used_percent")
                .and_then(Value::as_f64)
                .filter(|v| v.is_finite())
        {
            let minutes = win
                .get("window_minutes")
                .and_then(Value::as_i64)
                .filter(|&m| m > 0);
            let kind = match minutes {
                Some(300) => AgentLimitWindowKind::Session,
                Some(10_080) => AgentLimitWindowKind::Weekly,
                _ => AgentLimitWindowKind::Other,
            };
            let resets_at_ms = win
                .get("resets_at")
                .and_then(Value::as_f64)
                .filter(|v| v.is_finite() && *v > 0.0)
                .map(seconds_to_ms);
            windows.push(ParsedLimitWindow {
                kind,
                label: None,
                used_percent: clamp_percent(used),
                resets_at_ms,
            });
        }
    }
    ParsedLimitReading::Reported {
        reported_at_ms,
        windows,
    }
}

#[derive(Debug, PartialEq)]
pub(super) enum AgyUsageParse {
    ModelTurn,
    Reading(ParsedLimitReading),
    Absent,
}

pub(super) fn read_agy_usage(stdout: &str, now_ms: i64) -> AgyUsageParse {
    for line in stdout.lines() {
        let trimmed = line.trim();
        if !trimmed.starts_with('{') {
            continue;
        }
        let Ok(json) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        let Some(obj) = json.as_object() else {
            continue;
        };
        if obj.get("status").and_then(Value::as_str) != Some("SUCCESS") {
            continue;
        }
        let Some(cmd) = obj.get("command").and_then(Value::as_object) else {
            continue;
        };
        if cmd.get("name").and_then(Value::as_str) != Some("usage") {
            continue;
        }
        let Some(groups) = cmd
            .get("data")
            .and_then(Value::as_object)
            .and_then(|d| d.get("groups"))
            .and_then(Value::as_array)
        else {
            continue;
        };

        let num_turns = obj.get("num_turns").and_then(Value::as_f64).unwrap_or(0.0);
        let has_conv_id = obj
            .get("conversation_id")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.is_empty());
        if num_turns > 0.0 || has_conv_id {
            return AgyUsageParse::ModelTurn;
        }

        let mut windows = Vec::new();
        for group in groups {
            let Some(g_obj) = group.as_object() else {
                continue;
            };
            let Some(name) = g_obj.get("name").and_then(Value::as_str) else {
                continue;
            };
            let label = name.chars().take(200).collect::<String>();
            let Some(buckets) = g_obj.get("buckets").and_then(Value::as_array) else {
                continue;
            };
            for bucket in buckets {
                let Some(b_obj) = bucket.as_object() else {
                    continue;
                };
                if b_obj.get("disabled").and_then(Value::as_bool) == Some(true) {
                    continue;
                }
                let Some(rem) = b_obj
                    .get("remaining_fraction")
                    .and_then(Value::as_f64)
                    .filter(|v| v.is_finite())
                else {
                    continue;
                };
                let kind = match b_obj.get("window").and_then(Value::as_str) {
                    Some("5h") => AgentLimitWindowKind::Session,
                    Some("weekly") => AgentLimitWindowKind::Weekly,
                    _ => AgentLimitWindowKind::Other,
                };
                let resets_at_ms = b_obj
                    .get("reset_time")
                    .and_then(Value::as_str)
                    .and_then(parse_rfc3339_ms)
                    .filter(|&ms| ms > 0);
                windows.push(ParsedLimitWindow {
                    kind,
                    label: Some(label.clone()),
                    used_percent: clamp_percent(((1.0 - rem) * 100.0).round()),
                    resets_at_ms,
                });
            }
        }

        return if windows.is_empty() {
            AgyUsageParse::Reading(ParsedLimitReading::Unreported {
                reported_at_ms: now_ms,
            })
        } else {
            AgyUsageParse::Reading(ParsedLimitReading::Reported {
                reported_at_ms: now_ms,
                windows,
            })
        };
    }
    AgyUsageParse::Absent
}

pub(super) fn with_resets(reading: ParsedLimitReading, now_ms: i64) -> ParsedLimitReading {
    match reading {
        ParsedLimitReading::Reported {
            reported_at_ms,
            windows,
        } => ParsedLimitReading::Reported {
            reported_at_ms,
            windows: windows
                .into_iter()
                .map(|mut w| {
                    if w.resets_at_ms.is_some_and(|r| r <= now_ms) {
                        w.used_percent = 0.0;
                    }
                    w
                })
                .collect(),
        },
        other => other,
    }
}

#[derive(Clone, Copy, Debug)]
pub(super) struct BotExhaustion {
    exhausted_at_ms: i64,
    resets_at_ms: Option<i64>,
}

pub(super) fn with_bot_exhaustion(
    reading: ParsedLimitReading,
    exhaustion: BotExhaustion,
) -> ParsedLimitReading {
    let reported_at = reading_reported_at(&reading);
    let mut windows = match reading {
        ParsedLimitReading::Reported { windows, .. } => windows,
        _ => Vec::new(),
    };
    if windows.iter().any(|w| w.used_percent >= 100.0) {
        return ParsedLimitReading::Reported {
            reported_at_ms: reported_at,
            windows,
        };
    }
    windows.push(ParsedLimitWindow {
        kind: AgentLimitWindowKind::Other,
        label: None,
        used_percent: 100.0,
        resets_at_ms: exhaustion.resets_at_ms,
    });
    ParsedLimitReading::Reported {
        reported_at_ms: reported_at.max(exhaustion.exhausted_at_ms),
        windows,
    }
}

/// Best-effort read-only check of an existing `model-access.sqlite` quota window without
/// ever creating a database file or waking `sigo-runtime`.
pub(super) fn read_local_bot_exhaustion(
    state_dir: &Path,
    agent: &str,
    now_ms: i64,
) -> Option<BotExhaustion> {
    let db_path = state_dir.join("model-access.sqlite");
    if !db_path.exists() {
        return None;
    }
    let conn = open_query_only_existing(&db_path, -1024, Duration::from_millis(200)).ok()?;
    let (exhausted_at_ms, resets_at_ms): (i64, Option<i64>) = conn
        .query_row(
            "SELECT exhausted_at, resets_at FROM quota_windows
             WHERE provider_kind = ?1 AND state = 'exhausted'
               AND (resets_at IS NULL OR resets_at > ?2)
             ORDER BY exhausted_at DESC LIMIT 1",
            params![agent, now_ms],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .ok()?;
    Some(BotExhaustion {
        exhausted_at_ms,
        resets_at_ms,
    })
}

pub(super) fn reading_reported_at(reading: &ParsedLimitReading) -> i64 {
    match reading {
        ParsedLimitReading::None => 0,
        ParsedLimitReading::Unreported { reported_at_ms }
        | ParsedLimitReading::Reported { reported_at_ms, .. } => *reported_at_ms,
    }
}

pub(super) fn limit_reading_to_proto(agent: &str, reading: ParsedLimitReading) -> AgentLimitEntry {
    match reading {
        ParsedLimitReading::None => AgentLimitEntry {
            agent: agent.to_owned(),
            state: AgentLimitState::None as i32,
            has_reported_at: false,
            reported_at_ms: 0,
            windows: Vec::new(),
        },
        ParsedLimitReading::Unreported { reported_at_ms } => AgentLimitEntry {
            agent: agent.to_owned(),
            state: AgentLimitState::Unreported as i32,
            has_reported_at: true,
            reported_at_ms,
            windows: Vec::new(),
        },
        ParsedLimitReading::Reported {
            reported_at_ms,
            windows,
        } => AgentLimitEntry {
            agent: agent.to_owned(),
            state: AgentLimitState::Reported as i32,
            has_reported_at: true,
            reported_at_ms,
            windows: windows
                .into_iter()
                .take(32)
                .map(|w| AgentLimitWindow {
                    kind: w.kind as i32,
                    label: w.label,
                    used_percent: w.used_percent,
                    has_resets_at: w.resets_at_ms.is_some(),
                    resets_at_ms: w.resets_at_ms.unwrap_or(0),
                })
                .collect(),
        },
    }
}

pub(super) fn clamp_percent(value: f64) -> f64 {
    value.clamp(0.0, 100.0)
}

pub(super) fn parse_rfc3339_ms(input: &str) -> Option<i64> {
    parse_rfc3339(input.trim()).ok().map(|time| time.0)
}

/// Unix seconds from a provider payload as whole milliseconds, rounded to nearest.
#[expect(
    clippy::cast_possible_truncation,
    reason = "float-to-int `as` saturates; callers pass finite, positive epoch seconds"
)]
fn seconds_to_ms(seconds: f64) -> i64 {
    (seconds * 1000.0).round() as i64
}
