use crate::{Favorites, KeyboardPreferences, PaletteMemory, ShortcutError, ShortcutsSnapshot};
use serde::Serialize;
use std::path::Path;

const PREFERENCES_FILE: &str = "keyboard-preferences.json";
const PALETTE_MEMORY_FILE: &str = "palette-memory.json";
const PALETTE_FAVORITES_FILE: &str = "palette-favorites.json";
const MAX_KEYBOARD_BACKUP_BYTES: usize = 32_768;

pub fn serialize_preferences(preferences: &KeyboardPreferences) -> Result<String, ShortcutError> {
    if preferences.version != 3 || preferences.bindings.len() > 64 {
        return Err(ShortcutError::InvalidPreferences(
            "Use a version 3 keyboard backup with at most 64 bindings.".into(),
        ));
    }
    let encoded = serde_json::to_string(preferences)
        .map_err(|err| ShortcutError::InvalidPreferences(err.to_string()))?;
    if encoded.len() > MAX_KEYBOARD_BACKUP_BYTES {
        return Err(ShortcutError::InvalidPreferences(
            "Use a keyboard backup of at most 32768 bytes.".into(),
        ));
    }
    Ok(encoded)
}

fn load_validated_preferences(path: &Path) -> Option<KeyboardPreferences> {
    let raw = std::fs::read_to_string(path).ok()?;
    let preferences = serde_json::from_str(&raw).ok()?;
    serialize_preferences(&preferences).ok()?;
    Some(preferences)
}

fn load_json_object<T: serde::de::DeserializeOwned>(path: &Path) -> Option<T> {
    let raw = std::fs::read_to_string(path).ok()?;
    if raw.len() > 262_144 {
        return None;
    }
    serde_json::from_str(&raw).ok()
}

/// Replaces a `0600` file in one step, so a reader never sees half of it.
pub(crate) fn write_private_file(path: &Path, content: &str) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    sigo_platform::private_file::write_private_file(path, content.as_bytes())
}

pub(crate) fn load(dir: &Path) -> ShortcutsSnapshot {
    ShortcutsSnapshot {
        preferences: load_validated_preferences(&dir.join(PREFERENCES_FILE)).unwrap_or_default(),
        palette_memory: load_json_object(&dir.join(PALETTE_MEMORY_FILE)).unwrap_or_default(),
        palette_favorites: load_json_object(&dir.join(PALETTE_FAVORITES_FILE)).unwrap_or_default(),
        ..ShortcutsSnapshot::default()
    }
}

pub(crate) fn save_preferences(
    dir: &Path,
    preferences: &KeyboardPreferences,
) -> Result<(), ShortcutError> {
    write_private_file(
        &dir.join(PREFERENCES_FILE),
        &serialize_preferences(preferences)?,
    )?;
    Ok(())
}

pub(crate) fn export_preferences(
    path: &Path,
    preferences: &KeyboardPreferences,
) -> Result<(), ShortcutError> {
    write_private_file(path, &serialize_preferences(preferences)?)?;
    Ok(())
}

pub(crate) fn save_memory(dir: &Path, memory: &PaletteMemory) -> Result<(), ShortcutError> {
    if memory.version != 1
        || memory.visits.iter().any(|visit| {
            !visit.score.is_finite() || visit.score < 0.0 || !visit.visited_at.is_finite()
        })
        || memory
            .choices
            .iter()
            .any(|choice| !choice.chosen_at.is_finite())
    {
        return Err(ShortcutError::InvalidPaletteData(
            "Invalid palette memory. Reload the palette and try again.".into(),
        ));
    }
    save_palette(&dir.join(PALETTE_MEMORY_FILE), memory)
}

pub(crate) fn save_favorites(dir: &Path, favorites: &Favorites) -> Result<(), ShortcutError> {
    if favorites.version != 1 {
        return Err(ShortcutError::InvalidPaletteData(
            "Invalid favorites version. Reload the palette and try again.".into(),
        ));
    }
    save_palette(&dir.join(PALETTE_FAVORITES_FILE), favorites)
}

fn save_palette(path: &Path, data: &impl Serialize) -> Result<(), ShortcutError> {
    let encoded = serde_json::to_string(data)
        .map_err(|err| ShortcutError::InvalidPaletteData(err.to_string()))?;
    if encoded.len() > 262_144 {
        return Err(ShortcutError::InvalidPaletteData(
            "Palette data exceeds the size limit. Remove entries and try again.".into(),
        ));
    }
    write_private_file(path, &encoded)?;
    Ok(())
}
