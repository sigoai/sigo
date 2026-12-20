//! Shared Space display-name derivation matching `contexts/layout/src/contract/spaces.ts`
//! and Herdr App's `space_name()` / `folder_name()` rules (ADR-0019).
//!
//! Both `sigo-daemon` (`WorkbenchService/GetCatalog`) and desktop client crates
//! (`sigo-layout-client`) call this single implementation so local and remote Space names never
//! diverge.

/// Contextual path sources used to derive an unnamed Space's display name.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct SpaceNameSources<'a> {
    /// Git checkout root path; preferred over `place` so worktree names are not masked by
    /// subdirectories.
    pub checkout_path: Option<&'a str>,
    /// Current working directory of the first Terminal in layout order.
    pub place: Option<&'a str>,
    /// Target machine user home directory; folded to `"~"` when matched exactly.
    pub home: Option<&'a str>,
}

fn non_empty_trimmed(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|s| !s.is_empty())
}

fn strip_trailing_separators(path: &str) -> &str {
    path.trim_end_matches(['/', '\\'])
}

/// Display name for a folder: final path segment, or `"~"` for the home directory.
///
/// Mirrors `folderName()` in `contexts/layout/src/contract/spaces.ts`.
#[must_use]
pub fn folder_name(path: Option<&str>, home: Option<&str>) -> Option<String> {
    let full = non_empty_trimmed(path)?;
    let trimmed = strip_trailing_separators(full);
    let home_path = non_empty_trimmed(home)
        .map(strip_trailing_separators)
        .filter(|h| !h.is_empty());
    if home_path == Some(trimmed) {
        return Some(String::from("~"));
    }
    if trimmed.is_empty() {
        return full.chars().next().map(|c| c.to_string());
    }
    let segment = trimmed
        .split(['/', '\\'])
        .rev()
        .find(|part| !part.is_empty())
        .unwrap_or(trimmed);
    Some(segment.to_owned())
}

/// Derives a Space's display name from its explicit name, checkout root / first Terminal place /
/// launch folder, and 0-based layout index.
///
/// Precedence:
/// 1. Explicit non-blank `explicit_name`
/// 2. `folder_name` of `checkout_path` > `place` > `space_folder` (folding `home` to `"~"`)
/// 3. `"Space {index + 1}"`
///
/// Mirrors `spaceDisplayName()` in `contexts/layout/src/contract/spaces.ts`.
#[must_use]
pub fn space_display_name(
    explicit_name: Option<&str>,
    space_folder: Option<&str>,
    index: usize,
    sources: SpaceNameSources<'_>,
) -> String {
    if let Some(name) = non_empty_trimmed(explicit_name) {
        return name.to_owned();
    }
    let path = non_empty_trimmed(sources.checkout_path)
        .or_else(|| non_empty_trimmed(sources.place))
        .or_else(|| non_empty_trimmed(space_folder));
    if let Some(derived) = folder_name(path, sources.home) {
        return derived;
    }
    format!("Space {}", index + 1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explicit_name_takes_precedence_and_trims_whitespace() {
        let name = space_display_name(
            Some("  Release  "),
            Some("/Users/dev/sigo"),
            0,
            SpaceNameSources {
                checkout_path: Some("/Users/dev/checkout"),
                place: Some("/Users/dev/place"),
                home: Some("/Users/dev"),
            },
        );
        assert_eq!(name, "Release");
    }

    #[test]
    fn checkout_path_takes_precedence_over_place_and_folder() {
        let name = space_display_name(
            Some("   "),
            Some("/Users/dev/initial"),
            2,
            SpaceNameSources {
                checkout_path: Some("/Users/dev/repos/sigo-wt/"),
                place: Some("/Users/dev/repos/sigo-wt/crates/sigo-types"),
                home: Some("/Users/dev"),
            },
        );
        assert_eq!(name, "sigo-wt");
    }

    #[test]
    fn folds_home_directory_to_tilde_with_or_without_trailing_slash() {
        assert_eq!(
            folder_name(Some("/Users/dev"), Some("/Users/dev")),
            Some(String::from("~"))
        );
        assert_eq!(
            folder_name(Some("/Users/dev/"), Some("/Users/dev")),
            Some(String::from("~"))
        );
        assert_eq!(
            folder_name(Some("/Users/dev"), Some("/Users/dev/")),
            Some(String::from("~"))
        );
        let name = space_display_name(
            None,
            None,
            0,
            SpaceNameSources {
                checkout_path: None,
                place: Some("/Users/dev/"),
                home: Some("/Users/dev"),
            },
        );
        assert_eq!(name, "~");
    }

    #[test]
    fn handles_root_path_and_windows_separators() {
        assert_eq!(
            folder_name(Some("/"), Some("/Users/dev")),
            Some(String::from("/"))
        );
        assert_eq!(
            folder_name(Some("///"), Some("/Users/dev")),
            Some(String::from("/"))
        );
        assert_eq!(
            folder_name(Some(r"C:\Users\dev\sigo\"), Some(r"C:\Users\dev")),
            Some(String::from("sigo"))
        );
        assert_eq!(
            folder_name(Some(r"C:\Users\dev\"), Some(r"C:\Users\dev")),
            Some(String::from("~"))
        );
    }

    #[test]
    fn falls_back_to_space_index_when_no_name_or_path_exists() {
        assert_eq!(
            space_display_name(None, None, 0, SpaceNameSources::default()),
            "Space 1"
        );
        assert_eq!(
            space_display_name(Some("  "), Some(""), 3, SpaceNameSources::default()),
            "Space 4"
        );
    }

    #[test]
    fn falls_back_to_space_folder_when_checkout_and_place_absent() {
        let name = space_display_name(
            None,
            Some("/tmp/workspace/demo"),
            1,
            SpaceNameSources::default(),
        );
        assert_eq!(name, "demo");
    }
}
