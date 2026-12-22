//! ICU root collation (UCA DUCET) comparison helpers.

use std::cmp::Ordering;

/// ICU root collation (UCA DUCET) comparison for deterministic `localeCompare` tie-breaking.
///
/// Avoids pulling large ICU collation data tables into the binary while preserving exact UCA
/// primary/secondary/tertiary ordering for ASCII punctuation, digits, case-folded Latin letters,
/// Latin-1 diacritics, and combining marks.
pub fn icu_root_cmp(a: &str, b: &str) -> Ordering {
    let ea = collation_elements(a);
    let eb = collation_elements(b);

    // Level 1: primary weights (skipping 0 = ignorable combining marks).
    let l1 = ea
        .iter()
        .filter_map(|&(p, _, _)| (p != 0).then_some(p))
        .cmp(eb.iter().filter_map(|&(p, _, _)| (p != 0).then_some(p)));
    if l1 != Ordering::Equal {
        return l1;
    }

    // Level 2: secondary weights (diacritics / accents).
    let l2 = ea
        .iter()
        .filter_map(|&(_, s, _)| (s != 0).then_some(s))
        .cmp(eb.iter().filter_map(|&(_, s, _)| (s != 0).then_some(s)));
    if l2 != Ordering::Equal {
        return l2;
    }

    // Level 3: tertiary weights (lowercase < uppercase).
    let l3 = ea
        .iter()
        .filter_map(|&(_, _, t)| (t != 0).then_some(t))
        .cmp(eb.iter().filter_map(|&(_, _, t)| (t != 0).then_some(t)));
    if l3 != Ordering::Equal {
        return l3;
    }

    // Level 4: identical code-point tie-break.
    a.cmp(b)
}

/// Exact UCA DUCET ordering of ASCII whitespace, punctuation, and symbols (`0x20..0x7F`).
const ASCII_DUCET_SYMBOLS: &str = " _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$";

fn ascii_symbol_primary(ch: char) -> Option<u32> {
    ASCII_DUCET_SYMBOLS
        .as_bytes()
        .iter()
        .position(|&b| u32::from(b) == ch as u32)
        .and_then(|idx| u32::try_from(idx + 1).ok())
}

fn latin1_decompose(ch: char) -> Option<(char, u16, bool)> {
    // (base_lowercase_letter, accent_secondary_weight, is_uppercase)
    // Secondary weights follow DUCET order: acute(0x21) < grave(0x22) < circumflex(0x24)
    // < diaeresis(0x25) < tilde(0x26) < ring(0x27) < cedilla(0x28).
    match ch {
        'À' => Some(('a', 0x22, true)),
        'Á' => Some(('a', 0x21, true)),
        'Â' => Some(('a', 0x24, true)),
        'Ã' => Some(('a', 0x26, true)),
        'Ä' => Some(('a', 0x25, true)),
        'Å' => Some(('a', 0x27, true)),
        'Ç' => Some(('c', 0x28, true)),
        'È' => Some(('e', 0x22, true)),
        'É' => Some(('e', 0x21, true)),
        'Ê' => Some(('e', 0x24, true)),
        'Ë' => Some(('e', 0x25, true)),
        'Ì' => Some(('i', 0x22, true)),
        'Í' => Some(('i', 0x21, true)),
        'Î' => Some(('i', 0x24, true)),
        'Ï' => Some(('i', 0x25, true)),
        'Ñ' => Some(('n', 0x26, true)),
        'Ò' => Some(('o', 0x22, true)),
        'Ó' => Some(('o', 0x21, true)),
        'Ô' => Some(('o', 0x24, true)),
        'Õ' => Some(('o', 0x26, true)),
        'Ö' => Some(('o', 0x25, true)),
        'Ù' => Some(('u', 0x22, true)),
        'Ú' => Some(('u', 0x21, true)),
        'Û' => Some(('u', 0x24, true)),
        'Ü' => Some(('u', 0x25, true)),
        'Ý' => Some(('y', 0x21, true)),
        'à' => Some(('a', 0x22, false)),
        'á' => Some(('a', 0x21, false)),
        'â' => Some(('a', 0x24, false)),
        'ã' => Some(('a', 0x26, false)),
        'ä' => Some(('a', 0x25, false)),
        'å' => Some(('a', 0x27, false)),
        'ç' => Some(('c', 0x28, false)),
        'è' => Some(('e', 0x22, false)),
        'é' => Some(('e', 0x21, false)),
        'ê' => Some(('e', 0x24, false)),
        'ë' => Some(('e', 0x25, false)),
        'ì' => Some(('i', 0x22, false)),
        'í' => Some(('i', 0x21, false)),
        'î' => Some(('i', 0x24, false)),
        'ï' => Some(('i', 0x25, false)),
        'ñ' => Some(('n', 0x26, false)),
        'ò' => Some(('o', 0x22, false)),
        'ó' => Some(('o', 0x21, false)),
        'ô' => Some(('o', 0x24, false)),
        'õ' => Some(('o', 0x26, false)),
        'ö' => Some(('o', 0x25, false)),
        'ù' => Some(('u', 0x22, false)),
        'ú' => Some(('u', 0x21, false)),
        'û' => Some(('u', 0x24, false)),
        'ü' => Some(('u', 0x25, false)),
        'ý' => Some(('y', 0x21, false)),
        'ÿ' => Some(('y', 0x25, false)),
        _ => None,
    }
}

fn collation_elements(input: &str) -> Vec<(u32, u16, u8)> {
    let mut out = Vec::with_capacity(input.len());
    for ch in input.chars() {
        if let Some(primary) = ascii_symbol_primary(ch) {
            out.push((primary, 0x20, 0x02));
        } else if ch.is_ascii_digit() {
            out.push((40 + u32::from(ch as u8 - b'0'), 0x20, 0x02));
        } else if ch.is_ascii_lowercase() {
            out.push((60 + u32::from(ch as u8 - b'a'), 0x20, 0x02));
        } else if ch.is_ascii_uppercase() {
            out.push((60 + u32::from(ch as u8 - b'A'), 0x20, 0x08));
        } else if let Some((base, accent, upper)) = latin1_decompose(ch) {
            out.push((
                60 + u32::from(base as u8 - b'a'),
                0x20,
                if upper { 0x08 } else { 0x02 },
            ));
            out.push((0, accent, 0x02));
        } else if ('\u{0300}'..='\u{036F}').contains(&ch) {
            // Combining diacritical marks are primary-ignorable and sort at Level 2.
            let sec = match ch {
                '\u{0301}' => 0x21,
                '\u{0300}' => 0x22,
                '\u{0302}' => 0x24,
                '\u{0308}' => 0x25,
                '\u{0303}' => 0x26,
                '\u{030A}' => 0x27,
                '\u{0327}' => 0x28,
                #[expect(
                    clippy::cast_possible_truncation,
                    reason = "`ch` is in U+0300..=U+036F, so the offset is below 0x70"
                )]
                _ => 0x30 + ((ch as u32 - 0x0300) as u16),
            };
            out.push((0, sec, 0x02));
        } else if (ch as u32) < 0x20 || ch == '\u{7F}' {
            // Control characters are completely ignorable at primary/secondary/tertiary levels.
            out.push((0, 0, 0));
        } else {
            out.push((0x1000 + (ch as u32), 0x20, 0x02));
        }
    }
    out
}
