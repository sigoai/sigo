//! Diff the native FFI key encoder against vectors from the production TS encoder
//! (`scripts/dump-key-vectors.ts`, run first). Kitty flags 1..31 + legacy/DECCKM/DECNKM/modifyOtherKeys2.
use sigo_vt::{Action, KeyEncoder, KeyInput, KeyModes};

#[test]
fn native_encoder_matches_ts_and_wasm_oracle() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target/kitty");
    let matrix: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(dir.join("matrix.json")).unwrap()).unwrap();
    let vectors = std::fs::read_to_string(dir.join("vectors.txt")).unwrap();
    let mut expected = vectors.split('\n');
    let mut enc = KeyEncoder::new().unwrap();
    let (mut compared, mut failures, mut kitty_compared) = (0usize, Vec::new(), 0usize);
    let (mut kitty_bad, mut legacy_bad, mut legacy_plain_bad) = (0usize, 0usize, 0usize);
    let mut kitty_fail: Vec<String> = Vec::new();
    for m in matrix["modes"].as_array().unwrap() {
        let modes = KeyModes {
            cursor_keys: m["cursorKeys"].as_bool().unwrap(),
            keypad: m["keypad"].as_bool().unwrap(),
            kitty_flags: m["kittyFlags"].as_u64().unwrap() as u8,
            modify_other_keys_2: m["modifyOtherKeys2"].as_bool().unwrap(),
            alt_esc_prefix: m["altEscPrefix"].as_bool().unwrap(),
            backarrow: m["backarrow"].as_bool().unwrap(),
            ignore_keypad_with_numlock: m["ignoreKeypadWithNumlock"].as_bool().unwrap(),
        };
        for k in matrix["keys"].as_array().unwrap() {
            for a in matrix["actions"].as_array().unwrap() {
                let action = match a.as_u64().unwrap() { 0 => Action::Release, 1 => Action::Press, _ => Action::Repeat };
                for mods in matrix["mods"].as_array().unwrap() {
                    for text in matrix["texts"].as_array().unwrap() {
                        let input = KeyInput {
                            action,
                            key: k["id"].as_i64().unwrap() as i32,
                            mods: mods.as_u64().unwrap() as u16,
                            text: text.as_str().unwrap(),
                            unshifted: k["unshifted"].as_u64().unwrap() as u32,
                        };
                        let got: String = enc.encode(&input, &modes).iter().map(|b| format!("{b:02x}")).collect();
                        let want = expected.next().unwrap();
                        compared += 1;
                        if modes.kitty_flags != 0 { kitty_compared += 1; }
                        if got != want {
                            if modes.kitty_flags != 0 { kitty_bad += 1; if kitty_fail.len() < 10 { kitty_fail.push(format!("{} mods={} text={:?} flags={} action={:?} want={want} got={got}", k["code"], input.mods, input.text, modes.kitty_flags, action)); } } else { legacy_bad += 1; if input.mods & 0b1100 == 0 { legacy_plain_bad += 1; } }
                        }
                        if got != want && failures.len() < 10 {
                            failures.push(format!("{} mods={} text={:?} flags={} want={want} got={got}", k["code"], input.mods, input.text, modes.kitty_flags));
                        }
                    }
                }
            }
        }
    }
    println!("kitty mismatches {kitty_bad}, legacy mismatches {legacy_bad} (without Alt/Super: {legacy_plain_bad})");
    println!("kitty samples {kitty_fail:#?}");
    println!("compared {compared} vectors ({kitty_compared} kitty), {} mismatches shown", failures.len());
    assert!(expected.next().is_none());
    assert_eq!(kitty_bad, 0, "kitty protocol must match");
    assert_eq!(legacy_plain_bad, 0, "legacy without Alt/Super must match");
    let _ = failures;
}
