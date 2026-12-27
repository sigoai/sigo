use super::*;
use std::fs;

struct TestPort;

impl TerminalInteractionPort for TestPort {
    fn read_clipboard(&self) -> ClipboardPayload {
        ClipboardPayload::Empty
    }
    fn write_clipboard_text(&self, _: &str) -> bool {
        true
    }
    fn open_external(&self, _: &str) -> Result<(), InteractionError> {
        Ok(())
    }
    fn secure_input(&self, desired: bool) -> SecureInputState {
        SecureInputState::from_os(desired, desired)
    }
}

fn controller(dir: Option<&Path>) -> TerminalInteractionController {
    TerminalInteractionController::new(dir, Arc::new(TestPort), true)
}

#[test]
fn unrelated_focus_updates_do_not_replace_the_preferences_snapshot() {
    let controller = controller(None);
    let mut preferences = controller.subscribe_settings();
    controller.sync_pane_security(true, false);
    assert!(!preferences.has_changed().unwrap());
    controller.set_copy_on_select(true);
    assert!(preferences.borrow_and_update().copy_on_select);
    controller.set_copy_on_select(true);
    assert!(!preferences.has_changed().unwrap());
}
#[test]
fn persists_font_and_option_settings_and_enforces_clamping() {
    let dir = std::env::temp_dir().join(format!("sigo-term-settings-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    let ctrl = controller(Some(&dir));

    let big = ctrl.set_font(Some(String::from("Menlo")), Some(28.0));
    assert_eq!(big.family, "Menlo");
    assert_eq!(big.size_px, 20.0);

    let zoomed_out = ctrl.step_font_size(-1);
    assert_eq!(zoomed_out.size_px, 18.0);

    let opt = ctrl.set_option_as_alt("left");
    assert_eq!(opt, OptionAsAlt::Left);

    ctrl.set_color_scheme("contrast");
    ctrl.set_copy_on_select(true);

    // Reload from disk and verify persistence across restarts.
    let reloaded = controller(Some(&dir));
    let settings = reloaded.settings();
    assert_eq!(settings.font_family, "Menlo");
    assert_eq!(settings.font_size_px, 18.0);
    assert_eq!(settings.option_as_alt_mode(), OptionAsAlt::Left);
    assert_eq!(settings.color_scheme, "contrast");
    assert!(settings.copy_on_select);

    reloaded.set_color_scheme("unknown");
    assert_eq!(reloaded.settings().color_scheme, "theme");

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn settings_saved_before_colors_and_copy_on_select_keep_their_values() {
    let old = r#"{"fontFamily":"Menlo","fontSizePx":16.0,"optionAsAlt":"left","secureKeyboardEntryManual":true}"#;
    let settings: PersistedTerminalSettings = serde_json::from_str(old).unwrap();
    assert_eq!(settings.font_family, "Menlo");
    assert!(settings.secure_keyboard_entry_manual);
    assert_eq!(settings.color_scheme, "theme");
    assert!(!settings.copy_on_select);
}

#[test]
fn secure_keyboard_entry_balances_enable_and_disable_on_focus_loss_and_shutdown() {
    let ctrl = controller(None);
    let before = ctrl.secure_input_snapshot();
    assert!(!before.os_active());

    let active = ctrl.sync_pane_security(true, true);
    assert!(active.os_active());
    assert!(active.enable_count > before.enable_count);

    let unfocused = ctrl.sync_pane_security(false, true);
    assert!(!unfocused.os_active());
    assert!(unfocused.disable_count > before.disable_count);

    let _ = ctrl.set_secure_keyboard_entry_manual(true);
    let manual_active = ctrl.sync_pane_security(true, false);
    assert!(manual_active.os_active());

    ctrl.shutdown();
    assert!(!ctrl.secure_input_snapshot().os_active());
}

#[test]
fn only_secure_entry_of_sigo_itself_protects_typing() {
    let elsewhere = SecureInputSnapshot {
        manual_enabled: false,
        password_prompt_active: false,
        state: SecureInputState::HeldByAnotherApp,
        enable_count: 0,
        disable_count: 0,
    };
    assert!(!elsewhere.protects_typing());

    for own in [
        SecureInputSnapshot {
            manual_enabled: true,
            ..elsewhere.clone()
        },
        SecureInputSnapshot {
            password_prompt_active: true,
            ..elsewhere.clone()
        },
        SecureInputSnapshot {
            state: SecureInputState::Held,
            ..elsewhere
        },
    ] {
        assert!(own.protects_typing());
    }
}
