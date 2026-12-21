//! Canonical key encoding parity tests against Kitty keyboard protocol and Ghostty/herdr-core
//! legacy vectors (ADR-0087 §4, SIGO-1048).

use sigo_vt::keys::{from_macos_keycode, from_w3c_code};
use sigo_vt::{
    KeyAction, KeyEncoder, KeyInput, KeyModes, KeyMods, OptionAsAlt, ScrollbackConfig, Terminal,
    TerminalModes,
};

struct Vector {
    name: &'static str,
    code: &'static str,
    action: KeyAction,
    mods: KeyMods,
    text: &'static str,
    modes: KeyModes,
    option_as_alt: OptionAsAlt,
    expected: &'static [u8],
}

fn encode_w3c(enc: &mut KeyEncoder, v: &Vector) -> Vec<u8> {
    let (key, unshifted) = from_w3c_code(v.code);
    enc.encode_with_option_as_alt(
        &KeyInput {
            action: v.action,
            key,
            mods: v.mods,
            consumed_mods: KeyMods::NONE,
            composing: false,
            text: v.text,
            unshifted_codepoint: unshifted,
        },
        &v.modes,
        v.option_as_alt,
    )
}

#[test]
fn kitty_keyboard_protocol_vectors_match_spec_across_all_flags() {
    let mut enc = KeyEncoder::new().expect("key encoder init");
    let kitty = |flags: u8| KeyModes {
        kitty_flags: flags,
        ..KeyModes::default()
    };

    let vectors = [
        Vector {
            name: "disambiguate: plain a sends text",
            code: "KeyA",
            action: KeyAction::Press,
            mods: KeyMods::NONE,
            text: "a",
            modes: kitty(1),
            option_as_alt: OptionAsAlt::True,
            expected: b"a",
        },
        Vector {
            name: "disambiguate: Ctrl+a sends CSI 97;5u",
            code: "KeyA",
            action: KeyAction::Press,
            mods: KeyMods::CTRL,
            text: "",
            modes: kitty(1),
            option_as_alt: OptionAsAlt::True,
            expected: b"\x1b[97;5u",
        },
        Vector {
            name: "disambiguate: Escape sends CSI 27u",
            code: "Escape",
            action: KeyAction::Press,
            mods: KeyMods::NONE,
            text: "",
            modes: kitty(1),
            option_as_alt: OptionAsAlt::True,
            expected: b"\x1b[27u",
        },
        Vector {
            name: "disambiguate: Shift+Enter sends CSI 13;2u",
            code: "Enter",
            action: KeyAction::Press,
            mods: KeyMods::SHIFT,
            text: "",
            modes: kitty(1),
            option_as_alt: OptionAsAlt::True,
            expected: b"\x1b[13;2u",
        },
        Vector {
            name: "disambiguate: Shift+Tab sends CSI 9;2u",
            code: "Tab",
            action: KeyAction::Press,
            mods: KeyMods::SHIFT,
            text: "",
            modes: kitty(1),
            option_as_alt: OptionAsAlt::True,
            expected: b"\x1b[9;2u",
        },
        Vector {
            name: "disambiguate: Shift+Backspace sends CSI 127;2u",
            code: "Backspace",
            action: KeyAction::Press,
            mods: KeyMods::SHIFT,
            text: "",
            modes: kitty(1),
            option_as_alt: OptionAsAlt::True,
            expected: b"\x1b[127;2u",
        },
        Vector {
            name: "disambiguate: Alt+Backspace sends CSI 127;3u",
            code: "Backspace",
            action: KeyAction::Press,
            mods: KeyMods::ALT,
            text: "",
            modes: kitty(1),
            option_as_alt: OptionAsAlt::True,
            expected: b"\x1b[127;3u",
        },
        Vector {
            name: "report events: repeat Ctrl+c sends :2",
            code: "KeyC",
            action: KeyAction::Repeat,
            mods: KeyMods::CTRL,
            text: "",
            modes: kitty(1 | 2),
            option_as_alt: OptionAsAlt::True,
            expected: b"\x1b[99;5:2u",
        },
        Vector {
            name: "report events: release Ctrl+c sends :3",
            code: "KeyC",
            action: KeyAction::Release,
            mods: KeyMods::CTRL,
            text: "",
            modes: kitty(1 | 2),
            option_as_alt: OptionAsAlt::True,
            expected: b"\x1b[99;5:3u",
        },
        Vector {
            name: "report all + alternates + associated: Shift+A sends CSI 97:65;2;65u",
            code: "KeyA",
            action: KeyAction::Press,
            mods: KeyMods::SHIFT,
            text: "A",
            modes: kitty(31),
            option_as_alt: OptionAsAlt::True,
            expected: b"\x1b[97:65;2;65u",
        },
        Vector {
            name: "report all: Enter sends CSI 13u",
            code: "Enter",
            action: KeyAction::Press,
            mods: KeyMods::NONE,
            text: "",
            modes: kitty(8),
            option_as_alt: OptionAsAlt::True,
            expected: b"\x1b[13u",
        },
        Vector {
            name: "all flags: Super+k press sends CSI 107;9u",
            code: "KeyK",
            action: KeyAction::Press,
            mods: KeyMods::SUPER,
            text: "",
            modes: kitty(31),
            option_as_alt: OptionAsAlt::True,
            expected: b"\x1b[107;9u",
        },
        Vector {
            name: "all flags: Up arrow with Shift+Alt sends CSI 1;4A",
            code: "ArrowUp",
            action: KeyAction::Press,
            mods: KeyMods::SHIFT.union(KeyMods::ALT),
            text: "",
            modes: kitty(1),
            option_as_alt: OptionAsAlt::True,
            expected: b"\x1b[1;4A",
        },
    ];

    for v in &vectors {
        let got = encode_w3c(&mut enc, v);
        assert_eq!(got, v.expected, "vector mismatch for {}", v.name);
    }
}

#[test]
fn legacy_and_modify_other_keys_vectors_match_ghostty_and_herdr_core() {
    let mut enc = KeyEncoder::new().expect("key encoder init");
    let legacy = KeyModes::default();

    let vectors = [
        Vector {
            name: "legacy: Ctrl+c sends ETX",
            code: "KeyC",
            action: KeyAction::Press,
            mods: KeyMods::CTRL,
            text: "",
            modes: legacy,
            option_as_alt: OptionAsAlt::True,
            expected: b"\x03",
        },
        Vector {
            name: "legacy: Ctrl+Space sends NUL",
            code: "Space",
            action: KeyAction::Press,
            mods: KeyMods::CTRL,
            text: " ",
            modes: legacy,
            option_as_alt: OptionAsAlt::True,
            expected: b"\x00",
        },
        Vector {
            name: "legacy: Backspace DECBKM off sends DEL",
            code: "Backspace",
            action: KeyAction::Press,
            mods: KeyMods::NONE,
            text: "",
            modes: legacy,
            option_as_alt: OptionAsAlt::True,
            expected: b"\x7f",
        },
        Vector {
            name: "legacy: Backspace DECBKM on sends BS",
            code: "Backspace",
            action: KeyAction::Press,
            mods: KeyMods::NONE,
            text: "",
            modes: KeyModes {
                dec: legacy.dec.union(TerminalModes::BACKARROW),
                ..legacy
            },
            option_as_alt: OptionAsAlt::True,
            expected: b"\x08",
        },
        Vector {
            name: "legacy: ArrowUp normal sends CSI A",
            code: "ArrowUp",
            action: KeyAction::Press,
            mods: KeyMods::NONE,
            text: "",
            modes: legacy,
            option_as_alt: OptionAsAlt::True,
            expected: b"\x1b[A",
        },
        Vector {
            name: "legacy: ArrowUp DECCKM sends SS3 A",
            code: "ArrowUp",
            action: KeyAction::Press,
            mods: KeyMods::NONE,
            text: "",
            modes: KeyModes {
                dec: legacy.dec.union(TerminalModes::CURSOR_KEYS),
                ..legacy
            },
            option_as_alt: OptionAsAlt::True,
            expected: b"\x1bOA",
        },
        Vector {
            name: "legacy: Shift+Tab sends CSI Z",
            code: "Tab",
            action: KeyAction::Press,
            mods: KeyMods::SHIFT,
            text: "",
            modes: legacy,
            option_as_alt: OptionAsAlt::True,
            expected: b"\x1b[Z",
        },
        Vector {
            name: "legacy: Alt+c sends ESC c",
            code: "KeyC",
            action: KeyAction::Press,
            mods: KeyMods::ALT,
            text: "c",
            modes: legacy,
            option_as_alt: OptionAsAlt::True,
            expected: b"\x1bc",
        },
        Vector {
            name: "legacy: Ctrl+Alt+c sends ESC ETX",
            code: "KeyC",
            action: KeyAction::Press,
            mods: KeyMods::CTRL.union(KeyMods::ALT),
            text: "",
            modes: legacy,
            option_as_alt: OptionAsAlt::True,
            expected: b"\x1b\x03",
        },
        Vector {
            name: "legacy: modifyOtherKeys 2 Shift+Enter sends CSI 27;2;13~",
            code: "Enter",
            action: KeyAction::Press,
            mods: KeyMods::SHIFT,
            text: "",
            modes: KeyModes {
                modify_other_keys_2: true,
                ..legacy
            },
            option_as_alt: OptionAsAlt::True,
            expected: b"\x1b[27;2;13~",
        },
        Vector {
            name: "legacy: key release emits nothing",
            code: "KeyA",
            action: KeyAction::Release,
            mods: KeyMods::NONE,
            text: "a",
            modes: legacy,
            option_as_alt: OptionAsAlt::True,
            expected: b"",
        },
    ];

    for v in &vectors {
        let got = encode_w3c(&mut enc, v);
        assert_eq!(got, v.expected, "vector mismatch for {}", v.name);
    }
}

#[cfg(target_os = "macos")]
#[test]
fn macos_canonical_alt_and_super_legacy_encoding_matches_herdr_core() {
    let mut enc = KeyEncoder::new().expect("key encoder init");
    let legacy = KeyModes::default();

    // macOS Option+c with composed UTF-8 "≈" sends ESC c when option_as_alt=True,
    // and keeps "≈" when option_as_alt=False.
    let (key_c, unshifted_c) = from_w3c_code("KeyC");
    let alt_c_as_alt = enc.encode_with_option_as_alt(
        &KeyInput {
            action: KeyAction::Press,
            key: key_c,
            mods: KeyMods::ALT,
            consumed_mods: KeyMods::NONE,
            composing: false,
            text: "≈",
            unshifted_codepoint: unshifted_c,
        },
        &legacy,
        OptionAsAlt::True,
    );
    assert_eq!(alt_c_as_alt, b"\x1bc");

    let alt_c_composed = enc.encode_with_option_as_alt(
        &KeyInput {
            action: KeyAction::Press,
            key: key_c,
            mods: KeyMods::ALT,
            consumed_mods: KeyMods::NONE,
            composing: false,
            text: "≈",
            unshifted_codepoint: unshifted_c,
        },
        &legacy,
        OptionAsAlt::False,
    );
    assert_eq!(alt_c_composed, "≈".as_bytes());

    // macOS Shift+Option+. sends ESC > when option_as_alt=True.
    let (key_period, unshifted_period) = from_w3c_code("Period");
    let shift_alt_period = enc.encode_with_option_as_alt(
        &KeyInput {
            action: KeyAction::Press,
            key: key_period,
            mods: KeyMods::ALT.union(KeyMods::SHIFT),
            consumed_mods: KeyMods::NONE,
            composing: false,
            text: ">",
            unshifted_codepoint: unshifted_period,
        },
        &legacy,
        OptionAsAlt::True,
    );
    assert_eq!(shift_alt_period, b"\x1b>");

    // macOS Super-held text produces empty output in legacy mode (native Ghostty/herdr-core canonical).
    let (key_b, unshifted_b) = from_w3c_code("KeyB");
    let super_b = enc.encode_with_option_as_alt(
        &KeyInput {
            action: KeyAction::Press,
            key: key_b,
            mods: KeyMods::SUPER,
            consumed_mods: KeyMods::NONE,
            composing: false,
            text: "b",
            unshifted_codepoint: unshifted_b,
        },
        &legacy,
        OptionAsAlt::True,
    );
    assert_eq!(super_b, b"");

    let super_shift_b = enc.encode_with_option_as_alt(
        &KeyInput {
            action: KeyAction::Press,
            key: key_b,
            mods: KeyMods::SUPER.union(KeyMods::SHIFT),
            consumed_mods: KeyMods::NONE,
            composing: false,
            text: "B",
            unshifted_codepoint: unshifted_b,
        },
        &legacy,
        OptionAsAlt::True,
    );
    assert_eq!(super_shift_b, b"");
}

#[test]
fn encode_for_terminal_tracks_live_kitty_and_dec_modes() {
    let mut term = Terminal::new(80, 24, ScrollbackConfig::default()).expect("terminal init");
    let mut enc = KeyEncoder::new().expect("key encoder init");

    // Enable DECCKM and Kitty disambiguate + report events via VT sequences.
    term.feed(b"\x1b[?1h\x1b[>3u");
    let cap = term.capture(false).expect("capture modes");
    assert!(cap.modes.cursor_keys());
    assert_eq!(cap.kitty_keyboard_flags, 3);
    let modes = cap.key_modes();

    let (mac_a, mac_unshifted_a) = from_macos_keycode(0);
    assert_eq!((mac_a, mac_unshifted_a), from_w3c_code("KeyA"));

    let input = KeyInput {
        action: KeyAction::Press,
        key: mac_a,
        mods: KeyMods::CTRL,
        consumed_mods: KeyMods::NONE,
        composing: false,
        text: "",
        unshifted_codepoint: mac_unshifted_a,
    };
    let from_term = enc.encode_for_terminal(&input, &term, OptionAsAlt::True);
    let from_modes = enc.encode(&input, &modes);
    assert_eq!(from_term, b"\x1b[97;5u");
    assert_eq!(from_term, from_modes);
}
