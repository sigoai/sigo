//! Bytes of typed keys, encoded against a live terminal the way Desktop does it. The browser's parser
//! must give the same bytes: `packages/terminal-engine/src/keys.test.ts` reads the same file. Rewrite
//! it with `SIGO_UPDATE_VECTORS=1 cargo test -p sigo-vt --test typed_key_vectors`.

use std::fmt::Write as _;
use std::path::Path;

use sigo_vt::keys::{from_w3c_code, us_codepoint};
use sigo_vt::{KeyAction, KeyEncoder, KeyInput, KeyMods, OptionAsAlt, ScrollbackConfig, Terminal};

/// What the program wrote before the keys: the modes that change key bytes.
const PROGRAMS: &[&str] = &[
    "",
    "\x1b[?1h",
    "\x1b=",
    "\x1b[?67h",
    "\x1b[?1036l",
    "\x1b[>4;2m",
    "\x1b[>1u",
    "\x1b[>31u",
];

const NAMED: &[&str] = &[
    "Enter",
    "NumpadEnter",
    "Tab",
    "Backspace",
    "Escape",
    "Delete",
    "Insert",
    "Home",
    "End",
    "PageUp",
    "PageDown",
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    "F1",
    "F2",
    "F3",
    "F4",
    "F5",
    "F6",
    "F7",
    "F8",
    "F9",
    "F10",
    "F11",
    "F12",
    "F13",
    "F20",
];

const PRINTING: &[&str] = &[
    "KeyA",
    "KeyC",
    "KeyI",
    "KeyM",
    "KeyV",
    "KeyZ",
    "Digit2",
    "Digit6",
    "Space",
    "Minus",
    "Equal",
    "BracketLeft",
    "BracketRight",
    "Backslash",
    "Semicolon",
    "Quote",
    "Comma",
    "Period",
    "Slash",
    "Backquote",
];

fn vectors() -> String {
    let mut out = String::from("[\n");
    for (index, program) in PROGRAMS.iter().enumerate() {
        let mut terminal =
            Terminal::new(80, 24, ScrollbackConfig::default()).expect("terminal init");
        terminal.feed(program.as_bytes());
        let mut encoder = KeyEncoder::new().expect("key encoder init");
        let mut line = |code: &str, mods: u16, text: &str, action: KeyAction| {
            let (key, unshifted_codepoint) = from_w3c_code(code);
            let input = KeyInput {
                action,
                key,
                mods: KeyMods::from_bits(mods),
                consumed_mods: KeyMods::NONE,
                composing: false,
                text,
                unshifted_codepoint,
            };
            let bytes = encoder.encode_for_terminal(&input, &terminal, OptionAsAlt::True);
            let hex = bytes.iter().fold(String::new(), |mut hex, byte| {
                write!(hex, "{byte:02x}").expect("write to a string");
                hex
            });
            let repeat = action == KeyAction::Repeat;
            format!("[{key}, {unshifted_codepoint}, {mods}, {repeat}, {text:?}, \"{hex}\"]")
        };
        let mut keys = Vec::new();
        // Every combination of Shift, Control and Option, then Command alone.
        for mods in 0..=8 {
            for code in NAMED {
                keys.push(line(code, mods, "", KeyAction::Press));
            }
            for code in PRINTING {
                // Control, Option and Command chords carry no text; plain keys carry what they type.
                let typed = char::from_u32(us_codepoint(code))
                    .expect("a printing key")
                    .to_string();
                let text = match mods {
                    0 => typed,
                    1 => typed.to_uppercase(),
                    _ => String::new(),
                };
                keys.push(line(code, mods, &text, KeyAction::Press));
            }
        }
        keys.push(line("ArrowUp", 0, "", KeyAction::Repeat));
        // A layout other than US: the text wins over the key's position.
        keys.push(line("KeyQ", 0, "a", KeyAction::Press));
        let program = program.replace('\x1b', "\\u001b");
        let comma = if index + 1 == PROGRAMS.len() { "" } else { "," };
        writeln!(
            out,
            "{{\"program\": \"{program}\", \"keys\": [\n{}\n]}}{comma}",
            keys.join(",\n")
        )
        .expect("write to a string");
    }
    out.push_str("]\n");
    out
}

#[test]
fn typed_keys_match_the_vectors_the_browser_checks() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/typed-keys.json");
    let actual = vectors();
    if std::env::var_os("SIGO_UPDATE_VECTORS").is_some() {
        std::fs::write(&path, &actual).expect("write the vectors");
    }
    let expected = std::fs::read_to_string(&path).expect("read the vectors");
    assert!(
        actual == expected,
        "typed key bytes changed: see the module comment"
    );
}
