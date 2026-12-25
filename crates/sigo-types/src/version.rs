//! Release versions, parsed once where they enter the process (ADR-0072, ADR-0101).

use std::fmt;

/// Strictly validated `major.minor.patch` release version (non-zero, no leading zeros).
///
/// The fields are in precedence order, so the derived ordering is release order.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct SemVer {
    pub major: u32,
    pub minor: u32,
    pub patch: u32,
}

/// The text is not a release version.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("invalid semantic version: {0}")]
pub struct InvalidSemVer(pub String);

impl SemVer {
    pub fn parse(raw: &str) -> Result<Self, InvalidSemVer> {
        Self::parse_components(raw).ok_or_else(|| InvalidSemVer(raw.to_owned()))
    }

    fn parse_components(raw: &str) -> Option<Self> {
        let mut parts = raw.split('.');
        let version = Self {
            major: parse_component(parts.next()?)?,
            minor: parse_component(parts.next()?)?,
            patch: parse_component(parts.next()?)?,
        };
        let is_zero = version.major == 0 && version.minor == 0 && version.patch == 0;
        (parts.next().is_none() && !is_zero).then_some(version)
    }

    /// Returns `true` if `candidate` is strictly older than `installed`.
    pub fn is_downgrade(candidate: Self, installed: Self) -> bool {
        candidate < installed
    }
}

impl fmt::Display for SemVer {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}.{}.{}", self.major, self.minor, self.patch)
    }
}

fn parse_component(part: &str) -> Option<u32> {
    let is_canonical = !part.is_empty()
        && part.len() <= 9
        && (part.len() == 1 || !part.starts_with('0'))
        && part.bytes().all(|b| b.is_ascii_digit());
    is_canonical.then(|| part.parse().ok()).flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_order_by_number_and_reject_other_spellings() {
        let version = |raw| SemVer::parse(raw).unwrap();
        assert!(version("0.1.9") < version("0.1.30"));
        assert!(version("0.9.9") < version("1.0.0"));
        assert_eq!(version("0.1.30").to_string(), "0.1.30");
        for raw in [
            "",
            "0.0.0",
            "1.2",
            "1.2.3.4",
            "01.2.3",
            "1.2.3-rc.1",
            "v1.2.3",
        ] {
            assert_eq!(SemVer::parse(raw), Err(InvalidSemVer(raw.to_owned())));
        }
    }
}
