//! Property tests for fractional-index sort keys and Task insertion ordering (ADR-0085).

use std::collections::BTreeSet;

use proptest::prelude::*;
use sigo_types::test_support::PropTier;
use sigo_workspace_replica::{
    SortKeyBoundsError, TaskSibling, generate_sort_key_between, generate_trailing_sort_key,
    order_task_insertion,
};

const ALPHABET: &[u8] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

fn base62_value() -> impl Strategy<Value = String> {
    prop_oneof![
        4 => prop::collection::vec(prop::sample::select(ALPHABET), 1..=8)
            .prop_map(|chars| chars.into_iter().map(char::from).collect::<String>()),
        1 => Just("0".to_owned()),
        1 => Just("00".to_owned()),
        1 => Just("0000000000".to_owned()),
        1 => Just("z".to_owned()),
        1 => Just("zz".to_owned()),
        1 => Just("zzzzzzzzzz".to_owned()),
    ]
}

fn ordered_pair() -> impl Strategy<Value = (String, String)> {
    (base62_value(), base62_value()).prop_filter_map("distinct ordered pair", |(a, b)| {
        match a.cmp(&b) {
            std::cmp::Ordering::Less => Some((a, b)),
            std::cmp::Ordering::Greater => Some((b, a)),
            std::cmp::Ordering::Equal => None,
        }
    })
}

#[derive(Debug, Clone, Copy)]
enum Insertion {
    Head,
    Tail,
    Midpoint,
}

fn insertion() -> impl Strategy<Value = Insertion> {
    prop_oneof![
        Just(Insertion::Head),
        Just(Insertion::Tail),
        Just(Insertion::Midpoint),
    ]
}

proptest! {
    #![proptest_config(sigo_types::proptest_config!(PropTier::Unit))]

    #[test]
    fn prop_generate_sort_key_between_is_strictly_between_adversarial_base62_pairs(
        (a, b) in ordered_pair()
    ) {
        match generate_sort_key_between(Some(&a), Some(&b)) {
            Ok(key) => prop_assert!(a < key && key < b, "{a:?} < {key:?} < {b:?}"),
            Err(SortKeyBoundsError::NoRoom { .. }) => {
                prop_assert_eq!(b, format!("{a}0"));
            }
            Err(other) => return Err(TestCaseError::fail(format!("unexpected error: {other}"))),
        }
    }

    #[test]
    fn prop_repeated_head_tail_midpoint_insertions_preserve_strict_total_order(
        ops in prop::collection::vec(insertion(), 1..=24),
        seeds in prop::collection::vec(0usize..=u16::MAX as usize, 1..=24),
    ) {
        let mut keys = vec![generate_sort_key_between(None, None).expect("initial key")];
        for (op, seed) in ops.into_iter().zip(seeds) {
            match op {
                Insertion::Head => {
                    match generate_sort_key_between(None, Some(&keys[0])) {
                        Ok(key) => {
                            prop_assert!(key < keys[0], "{key:?} < {:?}", keys[0]);
                            keys.insert(0, key);
                        }
                        Err(SortKeyBoundsError::NoRoom { .. }) => {}
                        Err(other) => return Err(TestCaseError::fail(format!("{other}"))),
                    }
                }
                Insertion::Tail => {
                    let last = keys.last().expect("non-empty").clone();
                    let key = generate_sort_key_between(Some(&last), None)
                        .expect("tail insertion");
                    prop_assert!(last < key, "{last:?} < {key:?}");
                    keys.push(key);
                }
                Insertion::Midpoint => {
                    if keys.len() < 2 {
                        let last = keys.last().expect("non-empty").clone();
                        let key = generate_sort_key_between(Some(&last), None)
                            .expect("tail insertion");
                        prop_assert!(last < key);
                        keys.push(key);
                    } else {
                        let index = seed % (keys.len() - 1);
                        let (left, right) = (keys[index].clone(), keys[index + 1].clone());
                        match generate_sort_key_between(Some(&left), Some(&right)) {
                            Ok(key) => {
                                prop_assert!(left < key && key < right, "{left:?} < {key:?} < {right:?}");
                                keys.insert(index + 1, key);
                            }
                            Err(SortKeyBoundsError::NoRoom { .. }) => {
                                prop_assert_eq!(right, format!("{left}0"));
                            }
                            Err(other) => return Err(TestCaseError::fail(format!("{other}"))),
                        }
                    }
                }
            }
            for pair in keys.windows(2) {
                prop_assert!(pair[0] < pair[1], "{:?} < {:?}", pair[0], pair[1]);
            }
            let unique: BTreeSet<&String> = keys.iter().collect();
            prop_assert_eq!(unique.len(), keys.len());
        }
    }

    #[test]
    fn prop_order_task_insertion_generates_strictly_ascending_keys_inside_bounds(
        count in 1usize..=5,
        choose_tail in any::<bool>(),
    ) {
        let prev = generate_sort_key_between(None, None).expect("initial key");
        let target = generate_sort_key_between(Some(&prev), None).expect("target key");
        prop_assert!(prev < target);
        let siblings = vec![
            TaskSibling { id: "prev".parse().unwrap(), sub_task_order_key: prev.clone() },
            TaskSibling { id: "target".parse().unwrap(), sub_task_order_key: target.clone() },
        ];
        if choose_tail {
            let keys = order_task_insertion(&siblings, count, None).expect("tail insertion");
            prop_assert_eq!(keys.len(), count);
            for pair in keys.windows(2) {
                prop_assert!(pair[0] < pair[1]);
            }
            prop_assert!(keys.first().expect("non-empty") > &target);
        } else {
            let keys = order_task_insertion(&siblings, count, Some(&"target".parse().unwrap()))
                .expect("before-target insertion");
            prop_assert_eq!(keys.len(), count);
            for pair in keys.windows(2) {
                prop_assert!(pair[0] < pair[1]);
            }
            prop_assert!(keys.first().expect("non-empty") > &prev);
            prop_assert!(keys.last().expect("non-empty") < &target);
        }
    }

    #[test]
    fn prop_equal_bounds_return_empty_batch_insertion(base in base62_value()) {
        let key = generate_sort_key_between(Some(&base), None).expect("trailing");
        let siblings = vec![
            TaskSibling { id: "prev".parse().unwrap(), sub_task_order_key: key.clone() },
            TaskSibling { id: "target".parse().unwrap(), sub_task_order_key: key.clone() },
        ];
        prop_assert_eq!(order_task_insertion(&siblings, 3, Some(&"target".parse().unwrap())), None);
        prop_assert!(generate_sort_key_between(Some(&key), Some(&key)).is_err());
    }
}

#[test]
fn adversarial_prefix_pairs_keep_strict_order_and_trailing_keys_extend() {
    let prefixes = [
        "0",
        "00",
        "0000000000",
        "z",
        "zz",
        "zzzzzzzzzz",
        "a",
        "a0",
        "aV",
    ];
    for (index, left) in prefixes.iter().enumerate() {
        for right in prefixes.iter().skip(index + 1) {
            if left.as_bytes() < right.as_bytes() {
                if *right == format!("{left}0") {
                    assert!(matches!(
                        generate_sort_key_between(Some(left), Some(right)),
                        Err(SortKeyBoundsError::NoRoom { .. })
                    ));
                } else {
                    let between = generate_sort_key_between(Some(left), Some(right))
                        .expect("ordered prefixes");
                    assert!(left.as_bytes() < between.as_bytes());
                    assert!(between.as_bytes() < right.as_bytes());
                }
            }
        }
        let trailing = generate_sort_key_between(Some(left), None).expect("trailing");
        assert!(trailing.as_bytes() > left.as_bytes());
    }
    let initial = generate_trailing_sort_key(None);
    assert!(initial.as_str() > "0");
    assert!(generate_trailing_sort_key(Some("zz")).as_str() > "zz");
}
