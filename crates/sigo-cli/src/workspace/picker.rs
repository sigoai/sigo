use super::{CliError, ErrorCode, IsTerminal, RawMode, RawTerminalGuard, Read, Write};

// ---- Interactive TTY fuzzy picker (with RAII termios restore) ----

#[derive(Debug, Clone)]
pub struct PickerOption<T> {
    pub value: T,
    pub label: String,
    pub hint: Option<String>,
}

pub fn can_choose_reference(is_json: bool) -> bool {
    !is_json && std::io::stdin().is_terminal() && std::io::stderr().is_terminal()
}

fn fuzzy_match(query: &str, text: &str) -> bool {
    let mut chars = text.chars();
    for q in query.chars() {
        let mut matched = false;
        for c in chars.by_ref() {
            if c == q {
                matched = true;
                break;
            }
        }
        if !matched {
            return false;
        }
    }
    true
}

fn filter_options<'a, T: AsRef<str>>(
    options: &'a [PickerOption<T>],
    query: &str,
) -> Vec<&'a PickerOption<T>> {
    let q = query.to_lowercase();
    if q.is_empty() {
        return options.iter().collect();
    }
    options
        .iter()
        .filter(|opt| {
            fuzzy_match(&q, &opt.label.to_lowercase())
                || fuzzy_match(&q, &opt.value.as_ref().to_lowercase())
                || opt
                    .hint
                    .as_deref()
                    .is_some_and(|h| fuzzy_match(&q, &h.to_lowercase()))
        })
        .collect()
}

pub fn choose_reference<T: Clone + AsRef<str>>(
    subject: &str,
    options: &[PickerOption<T>],
    next: &str,
) -> Result<T, CliError> {
    choose_reference_by(subject, options, next, |query| {
        filter_options(options, query)
    })
}

/// Like `choose_reference`, for a kind that has its own rule for what a query finds.
pub fn choose_reference_by<'a, T: Clone>(
    subject: &str,
    options: &'a [PickerOption<T>],
    next: &str,
    filter: impl Fn(&str) -> Vec<&'a PickerOption<T>>,
) -> Result<T, CliError> {
    if options.is_empty() {
        return Err(CliError::new(
            ErrorCode::Usage,
            format!("No {subject} references are available."),
            next,
        ));
    }

    #[cfg(unix)]
    let _raw_guard =
        RawTerminalGuard::enter(std::io::stdin(), RawMode::KeysWithSignals).map_err(|_| {
            CliError::new(
                ErrorCode::Failed,
                "Could not open interactive selector.",
                next,
            )
        })?;

    let mut stderr = std::io::stderr();
    let mut stdin = std::io::stdin();
    let mut query = String::new();
    let mut selected_idx: usize = 0;

    let render = |stderr: &mut std::io::Stderr, query: &str, selected_idx: usize| {
        let matches = filter(query);
        let _ = write!(stderr, "\r\nSelect a {subject}: {query}\r\n");
        for (idx, opt) in matches.iter().take(10).enumerate() {
            let marker = if idx == selected_idx { ">" } else { " " };
            if let Some(ref hint) = opt.hint {
                let _ = write!(stderr, "{marker} {} ({hint})\r\n", opt.label);
            } else {
                let _ = write!(stderr, "{marker} {}\r\n", opt.label);
            }
        }
        let _ = stderr.flush();
    };

    render(&mut stderr, &query, selected_idx);

    let mut buf = [0u8; 1];
    loop {
        match stdin.read(&mut buf) {
            Ok(0) | Err(_) => {
                return Err(CliError::new(
                    ErrorCode::Failed,
                    "Selection canceled.",
                    next,
                ));
            }
            Ok(_) => match buf[0] {
                b'\r' | b'\n' => {
                    let matches = filter(&query);
                    if let Some(chosen) = matches.get(selected_idx).or_else(|| matches.first()) {
                        let _ = write!(stderr, "\r\n");
                        let _ = stderr.flush();
                        return Ok(chosen.value.clone());
                    }
                }
                0x03 => {
                    return Err(CliError::new(
                        ErrorCode::Failed,
                        "Selection canceled.",
                        next,
                    ));
                }
                0x7f | 0x08 => {
                    query.pop();
                    selected_idx = 0;
                    render(&mut stderr, &query, selected_idx);
                }
                0x1b => {
                    let mut seq = [0u8; 2];
                    if stdin.read(&mut seq[0..1]).ok() == Some(1) && seq[0] == b'[' {
                        if stdin.read(&mut seq[1..2]).ok() == Some(1) {
                            let count = filter(&query).len();
                            if count > 0 {
                                if seq[1] == b'A' {
                                    selected_idx = selected_idx.saturating_sub(1);
                                } else if seq[1] == b'B' {
                                    selected_idx = (selected_idx + 1).min(count - 1);
                                }
                            }
                            render(&mut stderr, &query, selected_idx);
                        }
                    } else {
                        return Err(CliError::new(
                            ErrorCode::Failed,
                            "Selection canceled.",
                            next,
                        ));
                    }
                }
                byte if byte >= 0x20 => {
                    // Decode UTF-8 byte sequence if non-ASCII.
                    if byte < 0x80 {
                        query.push(byte as char);
                    } else {
                        let mut utf8 = vec![byte];
                        let needed = if byte & 0xE0 == 0xC0 {
                            1
                        } else if byte & 0xF0 == 0xE0 {
                            2
                        } else if byte & 0xF8 == 0xF0 {
                            3
                        } else {
                            0
                        };
                        for _ in 0..needed {
                            let mut next_b = [0u8; 1];
                            if stdin.read(&mut next_b).ok() == Some(1) {
                                utf8.push(next_b[0]);
                            }
                        }
                        if let Ok(s) = std::str::from_utf8(&utf8) {
                            query.push_str(s);
                        }
                    }
                    selected_idx = 0;
                    render(&mut stderr, &query, selected_idx);
                }
                _ => {}
            },
        }
    }
}
