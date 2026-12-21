//! Early intent codec properties (ADR-0085 section 2, P0 item 2). The codec is private.

use proptest::collection::vec;
use proptest::prelude::*;
use proptest::sample::select;
use sigo_types::test_support::PropTier;

use super::*;

fn operation() -> impl Strategy<Value = String> {
    let printable = || proptest::char::range('!', '~');
    prop_oneof![
        6 => vec(printable(), 1..=63).prop_map(String::from_iter),
        1 => vec(printable(), 62..=66).prop_map(String::from_iter),
        1 => vec(printable(), 250..=260).prop_map(String::from_iter),
        1 => any::<String>(),
        1 => select(vec!["", " ", "a b", "\u{4e2d}", "a\u{7f}"]).prop_map(str::to_owned),
    ]
}

fn payload() -> impl Strategy<Value = Vec<u8>> {
    prop_oneof![
        4 => vec(any::<u8>(), 0..64),
        1 => (1_020_usize..1_030).prop_map(|len| vec![0x5a; len]),
    ]
}

proptest! {
    #![proptest_config(sigo_types::proptest_config!(PropTier::Unit))]

    #[test]
    fn prop_early_intent_roundtrips_within_its_limits(
        operation in operation(),
        payload in payload(),
    ) {
        let valid_name = (1..=63).contains(&operation.len())
            && operation.bytes().all(|byte| byte.is_ascii_graphic());
        let valid = valid_name && payload.len() <= 1_024;
        let intent = EarlyIntent { operation, payload };
        match encode_early(Some(&intent)) {
            Ok(encoded) => {
                prop_assert!(valid);
                prop_assert_eq!(decode_early(&encoded), Ok(Some(intent)));
            }
            Err(_) => prop_assert!(!valid),
        }
    }

    #[test]
    fn prop_early_decoder_accepts_only_canonical_bytes(
        encoded in prop_oneof![
            3 => (0_u8..70, vec(proptest::char::range(' ', '\u{7f}'), 0..80), payload()).prop_map(
                |(len, name, payload)| {
                    [vec![len], String::from_iter(name).into_bytes(), payload].concat()
                },
            ),
            1 => vec(any::<u8>(), 0..1_200),
        ],
    ) {
        if let Ok(intent) = decode_early(&encoded) {
            prop_assert_eq!(encode_early(intent.as_ref()), Ok(encoded));
        }
    }
}

/// Truncated, overlong and empty early intents are rejected with a typed error (SIGO-1173).
#[test]
fn malformed_early_intents_are_rejected() {
    let cases: [&[u8]; 5] = [
        // Empty input.
        &[],
        // The length byte promises more operation bytes than the frame holds.
        &[4, b'p', b'i'],
        &[1],
        // A length field beyond the operation limit.
        &[0xff, b'a'],
        &[0x40; 65],
    ];
    for encoded in cases {
        assert_eq!(
            decode_early(encoded),
            Err(HandshakeError::InvalidEarlyIntent),
            "{encoded:?}"
        );
    }
}
