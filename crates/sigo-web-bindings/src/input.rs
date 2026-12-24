//! The shared terminal input rules for JavaScript. Keys are encoded in the parser Worker, by Ghostty.

#![expect(
    unreachable_pub,
    reason = "wasm-bindgen exports only `pub` functions, and nothing in Rust calls them"
)]

use js_sys::{Object, Reflect};
use sigo_terminal_input as rules;
use sigo_terminal_input::{KeyMods, LineEdit, keys};
use wasm_bindgen::prelude::*;

/// Who handles a pressed key: a shortcut (never typed text), the key encoder, or the input method,
/// which reports text.
#[wasm_bindgen]
#[derive(Clone, Copy)]
pub enum KeyRoute {
    Shortcut = "shortcut",
    Key = "key",
    Text = "text",
}

/// What to send for produced text: nothing, the exact text once, or the pressed key.
#[wasm_bindgen]
#[derive(Clone, Copy)]
pub enum TextRoute {
    Nothing = "nothing",
    Commit = "commit",
    Key = "key",
}

#[wasm_bindgen(typescript_custom_section)]
const TYPES: &str = r#"
/** A physical key as Ghostty's encoder names it, and its US code point. Both are 0 when unknown. */
export interface PhysicalKey {
  readonly key: number;
  readonly codepoint: number;
}
"#;

/// The key of a `KeyboardEvent.code`.
#[must_use]
#[wasm_bindgen(js_name = physicalKey, unchecked_return_type = "PhysicalKey")]
pub fn physical_key(code: &str) -> JsValue {
    let (key, codepoint) = keys::from_w3c_code(code);
    let out = Object::new();
    // Setting a plain property on a fresh object cannot fail.
    let _ = Reflect::set(&out, &"key".into(), &key.into());
    let _ = Reflect::set(&out, &"codepoint".into(), &codepoint.into());
    out.into()
}

/// Routes a key press. `mods` uses Ghostty's bits: Shift 1, Control 2, Alt 4, Command 8.
#[must_use]
#[wasm_bindgen(js_name = routeKey)]
pub fn route_key(mods: u16, composing: bool) -> KeyRoute {
    match rules::route_key(KeyMods::from_bits(mods), composing) {
        rules::KeyRoute::Shortcut => KeyRoute::Shortcut,
        rules::KeyRoute::Key => KeyRoute::Key,
        rules::KeyRoute::Text => KeyRoute::Text,
    }
}

/// Routes produced text. `composed` means it ends a composition; `fromKey` means the key press being
/// handled produced it.
#[must_use]
#[wasm_bindgen(js_name = routeText)]
pub fn route_text(
    text: &str,
    composed: bool,
    #[wasm_bindgen(js_name = fromKey)] from_key: bool,
) -> TextRoute {
    match rules::route_text(text, composed, from_key) {
        rules::TextRoute::Nothing => TextRoute::Nothing,
        rules::TextRoute::Commit => TextRoute::Commit,
        rules::TextRoute::Key => TextRoute::Key,
    }
}

/// The bytes of a line-editing shortcut (`word-left`, `delete-line`, ...), or `undefined` when the
/// program should get the encoded key.
#[must_use]
#[wasm_bindgen(js_name = lineEditBytes)]
pub fn line_edit_bytes(
    action: &str,
    #[wasm_bindgen(js_name = kittyFlags)] kitty_flags: u8,
) -> Option<Vec<u8>> {
    LineEdit::from_action(action)?
        .legacy_bytes(kitty_flags)
        .map(<[u8]>::to_vec)
}

/// Encodes pasted text, with the paste markers when the program asked for them.
#[must_use]
#[wasm_bindgen(js_name = encodeTextPaste)]
pub fn encode_text_paste(text: &str, bracketed: bool) -> Vec<u8> {
    rules::encode_text_paste(text, bracketed)
}
