use crate::PageZoomLevel;
use serde::{Deserialize, Serialize};
use sigo_account_client::{BridgeDensityPreference, BridgeThemePreference};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedAppearance {
    theme: String,
    density: String,
    /// Absent in files written before page zoom existed.
    #[serde(default, deserialize_with = "PageZoomLevel::deserialize_or_default")]
    page_zoom_percent: PageZoomLevel,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Appearance {
    pub theme: BridgeThemePreference,
    pub density: BridgeDensityPreference,
    pub page_zoom: PageZoomLevel,
}

impl Default for Appearance {
    fn default() -> Self {
        Self {
            theme: BridgeThemePreference::System,
            density: BridgeDensityPreference::Comfortable,
            page_zoom: PageZoomLevel::default(),
        }
    }
}

pub fn default_data_dir() -> PathBuf {
    for key in ["SIGO_TEST_DATA_DIR", "SIGO_STATE_DIR", "XDG_STATE_HOME"] {
        if let Ok(value) = std::env::var(key)
            && !value.trim().is_empty()
        {
            return PathBuf::from(value);
        }
    }
    if let Ok(home) = std::env::var("HOME")
        && !home.trim().is_empty()
    {
        return PathBuf::from(home).join(".config").join("sigo");
    }
    std::env::temp_dir().join("sigo-desktop")
}

fn appearance_file(data_dir: &Path) -> PathBuf {
    data_dir.join("appearance.json")
}

pub(crate) fn load_persisted_appearance(data_dir: &Path) -> Appearance {
    let Some(parsed) = std::fs::read_to_string(appearance_file(data_dir))
        .ok()
        .and_then(|raw| serde_json::from_str::<PersistedAppearance>(&raw).ok())
    else {
        return Appearance::default();
    };
    let theme = match BridgeThemePreference::parse(&parsed.theme) {
        BridgeThemePreference::Unspecified => BridgeThemePreference::System,
        other => other,
    };
    let density = match BridgeDensityPreference::parse(&parsed.density) {
        BridgeDensityPreference::Unspecified => BridgeDensityPreference::Comfortable,
        other => other,
    };
    Appearance {
        theme,
        density,
        page_zoom: parsed.page_zoom_percent,
    }
}

pub(crate) fn persist_appearance(
    data_dir: &Path,
    theme: &str,
    density: &str,
    page_zoom: PageZoomLevel,
) {
    let path = appearance_file(data_dir);
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let payload = PersistedAppearance {
        theme: theme.to_owned(),
        density: density.to_owned(),
        page_zoom_percent: page_zoom,
    };
    if let Ok(json) = serde_json::to_string_pretty(&payload) {
        let _ = std::fs::write(path, json);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::PageZoom;
    #[test]
    fn appearance_persists_and_reloads_from_disk() {
        let dir = std::env::temp_dir().join(format!(
            "sigo-web-surface-appearance-{}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let page_zoom = PageZoomLevel::default().after(PageZoom::In);
        persist_appearance(&dir, "light", "compact", page_zoom);
        let light_compact = |page_zoom| Appearance {
            theme: BridgeThemePreference::Light,
            density: BridgeDensityPreference::Compact,
            page_zoom,
        };
        assert_eq!(load_persisted_appearance(&dir), light_compact(page_zoom));

        // A file without the zoom, or with an invalid one, keeps its theme and density.
        for zoom in [
            "",
            r#","pageZoomPercent":"big""#,
            r#","pageZoomPercent":null"#,
            r#","pageZoomPercent":-10"#,
            r#","pageZoomPercent":115"#,
            r#","pageZoomPercent":900"#,
        ] {
            std::fs::write(
                appearance_file(&dir),
                format!(r#"{{"theme":"light","density":"compact"{zoom}}}"#),
            )
            .unwrap();
            assert_eq!(
                load_persisted_appearance(&dir),
                light_compact(PageZoomLevel::default()),
                "{zoom}"
            );
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}
