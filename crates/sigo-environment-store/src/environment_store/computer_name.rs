use super::COMPUTER_NAME_MAX_LEN;

/// The valid `SIGO_COMPUTER_NAME` override, if there is one.
pub(crate) fn computer_name_override() -> Option<String> {
    let raw = std::env::var("SIGO_COMPUTER_NAME").ok()?;
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.bytes().any(|b| b <= 0x1f || b == 0x7f) {
        return None;
    }
    Some(trimmed.chars().take(COMPUTER_NAME_MAX_LEN).collect())
}

/// The name in the macOS System Settings, else the hostname.
pub(crate) fn system_computer_name() -> String {
    #[cfg(unix)]
    if let Some(name) = sigo_platform::host::computer_name() {
        return normalize_environment_name(&name);
    }
    name_from_hostname(&read_hostname())
}

/// Bonjour adds `.local` to the hostname; it is not part of the name.
fn name_from_hostname(hostname: &str) -> String {
    let hostname = hostname.trim();
    normalize_environment_name(hostname.strip_suffix(".local").unwrap_or(hostname))
}

/// Normalizes a Computer display name to the 64-character ceiling with `"Sigo"` fallback.
pub fn normalize_environment_name(raw: &str) -> String {
    let printable: String = raw.chars().filter(|ch| !ch.is_control()).collect();
    let truncated: String = printable
        .trim()
        .chars()
        .take(COMPUTER_NAME_MAX_LEN)
        .collect();
    match truncated.trim_end() {
        "" => "Sigo".to_owned(),
        name => name.to_owned(),
    }
}

fn read_hostname() -> String {
    #[cfg(unix)]
    if let Ok(name) = sigo_platform::host::hostname()
        && !name.trim().is_empty()
    {
        return name.trim().to_owned();
    }
    std::env::var("HOSTNAME").unwrap_or_else(|_| "Sigo".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_default_name_has_no_local_suffix_and_stays_whole() {
        assert_eq!(name_from_hostname("Adas-MacBook.local\n"), "Adas-MacBook");
        assert_eq!(name_from_hostname("vps-tokyo"), "vps-tokyo");
        assert_eq!(name_from_hostname("db.example.com"), "db.example.com");
        assert_eq!(name_from_hostname(".local"), "Sigo");
        assert_eq!(
            normalize_environment_name(&"\u{1f600}".repeat(70)),
            "\u{1f600}".repeat(64)
        );
        assert_eq!(normalize_environment_name(" Ada\u{1b}[31m "), "Ada[31m");
    }
}
