//! Page zoom of Desktop Web content (SIGO-1198). Native UI and terminals keep their own size.

use serde::{Deserialize, Deserializer, Serialize};

const STEP_PERCENT: u32 = 10;
const MIN_PERCENT: u32 = 50;
const MAX_PERCENT: u32 = 200;
const DEFAULT_PERCENT: u32 = 100;

/// One page zoom request (`DesktopPageZoom` in `@sigo/keymap`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PageZoom {
    In,
    Out,
    Reset,
}

impl PageZoom {
    /// Parses the `@sigo/keymap` action name.
    #[must_use]
    pub fn from_action(action: &str) -> Option<Self> {
        match action {
            "in" => Some(Self::In),
            "out" => Some(Self::Out),
            "reset" => Some(Self::Reset),
            _ => None,
        }
    }

    /// The zoom a canonical keystroke asks for. `+` is Shift and `=` on a US keyboard.
    #[must_use]
    pub fn from_keystroke(keystroke: &str) -> Option<Self> {
        match keystroke {
            "cmd+=" | "shift+cmd+=" => Some(Self::In),
            "cmd+-" => Some(Self::Out),
            "cmd+0" => Some(Self::Reset),
            _ => None,
        }
    }
}

/// A zoom factor in whole percent: a multiple of 10 from 50 to 200.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(transparent)]
pub struct PageZoomLevel(u32);

impl Default for PageZoomLevel {
    fn default() -> Self {
        Self(DEFAULT_PERCENT)
    }
}

impl PageZoomLevel {
    fn from_percent(percent: u32) -> Option<Self> {
        ((MIN_PERCENT..=MAX_PERCENT).contains(&percent) && percent.is_multiple_of(STEP_PERCENT))
            .then_some(Self(percent))
    }

    /// The level after `zoom`, stopping at both ends of the range.
    #[must_use]
    pub fn after(self, zoom: PageZoom) -> Self {
        match zoom {
            PageZoom::In => Self((self.0 + STEP_PERCENT).min(MAX_PERCENT)),
            PageZoom::Out => Self((self.0 - STEP_PERCENT).max(MIN_PERCENT)),
            PageZoom::Reset => Self::default(),
        }
    }

    #[must_use]
    pub fn percent(self) -> u32 {
        self.0
    }

    /// `WKWebView.pageZoom` value.
    #[must_use]
    pub fn factor(self) -> f64 {
        f64::from(self.0) / 100.0
    }

    /// Reads a persisted level. An invalid value resets only the zoom, not the file it is in.
    pub fn deserialize_or_default<'de, D: Deserializer<'de>>(
        deserializer: D,
    ) -> Result<Self, D::Error> {
        let value = serde_json::Value::deserialize(deserializer)?;
        Ok(value
            .as_u64()
            .and_then(|percent| u32::try_from(percent).ok())
            .and_then(Self::from_percent)
            .unwrap_or_default())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn steps_by_a_tenth_and_stops_at_half_and_double() {
        let mut level = PageZoomLevel::default();
        level = level.after(PageZoom::In).after(PageZoom::In);
        assert!((level.factor() - 1.2).abs() < f64::EPSILON);
        for _ in 0..20 {
            level = level.after(PageZoom::In);
        }
        assert_eq!(level.percent(), 200);
        for _ in 0..20 {
            level = level.after(PageZoom::Out);
        }
        assert_eq!(level.percent(), 50);
        assert_eq!(level.after(PageZoom::Reset).percent(), 100);
    }

    #[test]
    fn reads_the_zoom_chords_and_nothing_else() {
        assert_eq!(PageZoom::from_keystroke("cmd+="), Some(PageZoom::In));
        assert_eq!(PageZoom::from_keystroke("shift+cmd+="), Some(PageZoom::In));
        assert_eq!(PageZoom::from_keystroke("cmd+-"), Some(PageZoom::Out));
        assert_eq!(PageZoom::from_keystroke("cmd+0"), Some(PageZoom::Reset));
        for other in ["=", "shift+cmd+-", "ctrl+cmd+0", "alt+cmd+=", "cmd+9"] {
            assert_eq!(PageZoom::from_keystroke(other), None, "{other}");
        }
    }
}
