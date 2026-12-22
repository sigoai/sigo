//! Property tests for the pure terminal control arbitration state machine (ADR-0085 section 2).

use std::collections::BTreeSet;

use proptest::collection::vec;
use proptest::prelude::*;
use sigo_records::records::{ControlHolder, InputRejection, MAX_RECORD_VIEWERS, TakeResult};
use sigo_terminal_streams::{ControlOp, ControlOutcome, ControlState, TakeRequest};
use sigo_types::test_support::PropTier;

fn holder() -> impl Strategy<Value = ControlHolder> {
    prop_oneof![
        2 => Just(ControlHolder::Computer),
        3 => prop_oneof![
            Just(None),
            (0u8..3).prop_map(|i| Some(format!("Device {i}"))),
        ]
        .prop_map(|name| ControlHolder::Device { name }),
    ]
}

fn presence_key() -> impl Strategy<Value = String> {
    (0u8..5).prop_map(|i| format!("device:{i}"))
}

fn pty() -> impl Strategy<Value = (u32, u64)> {
    (1u32..=4, 0u64..=2)
}

fn expected_restart_pty() -> impl Strategy<Value = Option<(u32, u64)>> {
    prop_oneof![
        2 => Just(None),
        2 => pty().prop_map(Some),
    ]
}

fn take_request() -> impl Strategy<Value = TakeRequest> {
    (
        1u64..=5,
        holder(),
        any::<bool>(),
        any::<bool>(),
        expected_restart_pty(),
        prop_oneof![2 => Just(None), 3 => pty().prop_map(Some)],
    )
        .prop_map(
            |(viewer_id, holder, visible, resume, expected_restart_pty, pty)| TakeRequest {
                viewer_id,
                holder,
                visible,
                resume,
                expected_restart_pty,
                pty,
            },
        )
}

fn op() -> impl Strategy<Value = ControlOp> {
    prop_oneof![
        3 => (1u64..=5, presence_key(), holder(), any::<bool>()).prop_map(
            |(viewer_id, presence_key, holder, visible)| ControlOp::Connect {
                viewer_id,
                presence_key,
                holder,
                visible,
            },
        ),
        2 => (1u64..=5).prop_map(|viewer_id| ControlOp::Disconnect { viewer_id }),
        2 => (1u64..=5, any::<bool>()).prop_map(|(viewer_id, visible)| {
            ControlOp::SetVisibility { viewer_id, visible }
        }),
        4 => take_request().prop_map(ControlOp::Take),
        2 => (1u64..=5, 0u32..=64).prop_map(|(viewer_id, epoch)| ControlOp::Input {
            viewer_id,
            epoch,
        }),
        1 => Just(ControlOp::DaemonRestart),
    ]
}

fn active_lease_count(state: &ControlState) -> usize {
    usize::from(state.lease().is_some_and(|lease| !lease.suspended))
}

proptest! {
    #![proptest_config(sigo_types::proptest_config!(PropTier::Sim))]

    #[test]
    fn prop_control_group_sequences_preserve_invariants(ops in vec(op(), 0..80)) {
        let mut state = ControlState::new(false);

        for operation in ops {
            let before = state.clone();
            let before_epoch = before.epoch();
            let before_active = active_lease_count(&before);
            let outcome = state.apply(operation.clone());

            prop_assert!(state.epoch() >= before_epoch, "epoch regressed from {before_epoch} to {}", state.epoch());
            prop_assert!(active_lease_count(&state) <= 1, "more than one active lease");

            match (operation, outcome) {
                (ControlOp::Connect { viewer_id, presence_key, holder, visible }, ControlOutcome::Connected) => {
                    let viewer = state
                        .viewers()
                        .iter()
                        .find(|viewer| viewer.viewer_id == viewer_id)
                        .expect("connected viewer is present");
                    prop_assert_eq!(&viewer.presence_key, &presence_key);
                    prop_assert_eq!(&viewer.holder, &holder);
                    prop_assert_eq!(viewer.visible, visible);
                }
                (ControlOp::Disconnect { viewer_id }, ControlOutcome::Disconnected { released_active, viewers_empty }) => {
                    prop_assert!(!state.viewers().iter().any(|viewer| viewer.viewer_id == viewer_id));
                    prop_assert_eq!(viewers_empty, state.viewers().is_empty());
                    if released_active {
                        prop_assert!(state.epoch() > before_epoch);
                    } else {
                        prop_assert_eq!(state.epoch(), before_epoch);
                    }
                    let _ = viewer_id;
                }
                (ControlOp::SetVisibility { viewer_id, visible }, ControlOutcome::Visibility { epoch_bumped }) => {
                    if let Some(viewer) = state
                        .viewers()
                        .iter()
                        .find(|viewer| viewer.viewer_id == viewer_id)
                    {
                        prop_assert_eq!(viewer.visible, visible);
                    }
                    let suspends_active_holder = !visible
                        && before
                            .lease()
                            .is_some_and(|lease| lease.viewer_id == viewer_id && !lease.suspended);
                    if suspends_active_holder {
                        prop_assert!(epoch_bumped);
                        prop_assert_eq!(state.epoch(), before_epoch + 1);
                        prop_assert!(state.lease().is_some_and(|lease| lease.suspended));
                    } else {
                        prop_assert!(!epoch_bumped);
                        prop_assert_eq!(state.epoch(), before_epoch);
                    }
                }
                (ControlOp::Take(request), ControlOutcome::Take { result, broadcast_change }) => {
                    if !request.visible {
                        prop_assert_eq!(state.epoch(), before_epoch, "hidden take must not bump epoch");
                        if request.resume {
                            prop_assert_eq!(result, TakeResult::Conflict);
                            prop_assert_eq!(&state, &before);
                        }
                        if before.lease().is_none()
                            && before.viewers().iter().any(|viewer| {
                                viewer.viewer_id != request.viewer_id && viewer.visible
                            })
                        {
                            prop_assert_eq!(result, TakeResult::Conflict);
                        }
                        if result == TakeResult::Taken {
                            prop_assert!(!broadcast_change);
                            prop_assert_eq!(state.epoch(), before_epoch);
                            let lease = state.lease().expect("hidden take installs a lease");
                            prop_assert_eq!(lease.viewer_id, request.viewer_id);
                            prop_assert!(lease.suspended, "hidden take must stay suspended");
                            if let Some(prior) = before.lease() {
                                prop_assert!(prior.suspended, "hidden take must not steal an active lease");
                                prop_assert_eq!(prior.viewer_id, request.viewer_id);
                            }
                            prop_assert_eq!(before_active, 0, "hidden take must not preempt an active holder");
                        }
                        if result == TakeResult::Conflict {
                            prop_assert!(!broadcast_change);
                            prop_assert_eq!(&state, &before);
                        }
                    } else {
                        prop_assert_eq!(result == TakeResult::Taken, broadcast_change);
                        if request.resume
                            && let Some((expected_pid, expected_created)) = request.expected_restart_pty
                            && (request.pty != Some((expected_pid, expected_created))
                                || before.taken_since_boot())
                        {
                            prop_assert_eq!(result, TakeResult::Conflict);
                            prop_assert_eq!(&state, &before);
                        }
                        if request.resume
                            && let Some(lease) = before.lease()
                            && lease.viewer_id != request.viewer_id
                            && !lease.suspended
                        {
                            prop_assert_eq!(result, TakeResult::Conflict);
                        }
                        if result == TakeResult::Taken {
                            prop_assert!(state.taken_since_boot());
                            prop_assert_eq!(state.epoch(), before_epoch + 1);
                            let lease = state.lease().expect("visible take installs a lease");
                            prop_assert_eq!(lease.viewer_id, request.viewer_id);
                            prop_assert!(!lease.suspended, "visible take must be active");
                            if let Some((expected_pid, expected_created)) = request.expected_restart_pty
                                && request.resume
                            {
                                prop_assert_eq!(request.pty, Some((expected_pid, expected_created)));
                                prop_assert!(!before.taken_since_boot());
                            }
                            if request.resume {
                                prop_assert!(before.lease().is_none_or(|lease| lease.viewer_id == request.viewer_id || lease.suspended));
                            }
                        }
                        if result == TakeResult::Conflict {
                            prop_assert!(!broadcast_change);
                            prop_assert_eq!(&state, &before);
                        }
                    }
                }
                (ControlOp::Input { viewer_id, epoch }, ControlOutcome::Input(result)) => {
                    prop_assert_eq!(&state, &before);
                    prop_assert_eq!(result, state.holds(viewer_id, epoch));
                    match result {
                        Ok(()) => {
                            prop_assert_eq!(state.epoch(), epoch);
                            let lease = state.lease().expect("accepted input requires a lease");
                            prop_assert_eq!(lease.viewer_id, viewer_id);
                            prop_assert!(!lease.suspended);
                        }
                        Err(InputRejection::NotHeld) => {
                            prop_assert!(state.lease().is_none_or(|lease| lease.viewer_id != viewer_id || lease.suspended));
                        }
                        Err(InputRejection::StaleEpoch) => {
                            let lease = state.lease().expect("stale epoch requires a lease");
                            prop_assert_eq!(lease.viewer_id, viewer_id);
                            prop_assert!(!lease.suspended);
                            prop_assert_ne!(state.epoch(), epoch);
                        }
                        Err(other) => prop_assert!(false, "holds returned unexpected rejection {other:?}"),
                    }
                }
                (ControlOp::DaemonRestart, ControlOutcome::Restarted { had_control_holder }) => {
                    prop_assert_eq!(had_control_holder, before_active == 1);
                    prop_assert!(state.epoch() >= before_epoch);
                    prop_assert_eq!(state.had_control_before_restart(), had_control_holder);
                    prop_assert!(state.lease().is_none());
                    prop_assert!(state.viewers().is_empty());
                    prop_assert!(!state.taken_since_boot());
                }
                (operation, outcome) => prop_assert!(false, "mismatched op/outcome: {operation:?} -> {outcome:?}"),
            }

            let viewers = state.presence_for("");
            prop_assert!(viewers.len() <= MAX_RECORD_VIEWERS);
            prop_assert!(viewers.iter().filter(|holder| matches!(holder, ControlHolder::Computer)).count() <= 1);
        }
    }

    #[test]
    fn prop_presence_deduplicates_and_caps_viewers(
        entries in vec((1u64..=12, 0u8..=10, any::<bool>(), any::<bool>()), 0..60),
        exclude_key in prop_oneof![Just(String::new()), (0u8..10).prop_map(|i| format!("device:{i}"))],
    ) {
        let mut state = ControlState::new(false);

        for (viewer_id, key_idx, is_computer, visible) in entries {
            // Reuse one presence key per viewer id to avoid replacing viewers with different keys.
            let presence_key = format!("device:{}", (viewer_id + u64::from(key_idx)) % 11);
            let holder = if is_computer {
                ControlHolder::Computer
            } else {
                ControlHolder::Device { name: Some(presence_key.clone()) }
            };
            let outcome = state.apply(ControlOp::Connect {
                viewer_id,
                presence_key,
                holder,
                visible,
            });
            prop_assert!(matches!(outcome, ControlOutcome::Connected));
            let current = state.presence_for(&exclude_key);
            let mut expected_keys = BTreeSet::new();
            let mut expected_computer = false;
            for viewer in state.viewers() {
                if !viewer.visible || viewer.presence_key == exclude_key {
                    continue;
                }
                match viewer.holder {
                    ControlHolder::Computer => expected_computer = true,
                    ControlHolder::Device { .. } => {
                        expected_keys.insert(viewer.presence_key.clone());
                    }
                }
            }
            let distinct = expected_keys.len() + usize::from(expected_computer);
            prop_assert_eq!(current.len(), distinct.min(MAX_RECORD_VIEWERS));
            prop_assert!(current.iter().filter(|holder| matches!(holder, ControlHolder::Computer)).count() <= 1);
            let mut seen_devices = BTreeSet::new();
            for holder in &current {
                if let ControlHolder::Device { name } = holder {
                    let key = name.as_ref().expect("device name encodes presence key");
                    prop_assert_ne!(key, &exclude_key);
                    prop_assert!(seen_devices.insert(key.clone()), "duplicate device presence {key}");
                }
            }
        }
    }

    #[test]
    fn prop_restart_resume_conflicts(
        pty_value in pty(),
        expected in expected_restart_pty(),
        had_holder in any::<bool>(),
        holder in holder(),
    ) {
        let mut state = ControlState::new(false);
        state.apply(ControlOp::Connect {
            viewer_id: 1,
            presence_key: "device:1".to_owned(),
            holder: holder.clone(),
            visible: true,
        });
        if had_holder {
            let take = state.apply(ControlOp::Take(TakeRequest {
                viewer_id: 1,
                holder: holder.clone(),
                visible: true,
                resume: false,
                expected_restart_pty: None,
                pty: Some(pty_value),
            }));
            prop_assert_eq!(take, ControlOutcome::Take { result: TakeResult::Taken, broadcast_change: true });
        }
        let restarted = state.apply(ControlOp::DaemonRestart);
        prop_assert_eq!(restarted, ControlOutcome::Restarted { had_control_holder: had_holder });
        state.apply(ControlOp::Connect {
            viewer_id: 2,
            presence_key: "device:2".to_owned(),
            holder: holder.clone(),
            visible: true,
        });
        let request = TakeRequest {
            viewer_id: 2,
            holder,
            visible: true,
            resume: true,
            expected_restart_pty: expected,
            pty: Some(pty_value),
        };
        let first = state.apply(ControlOp::Take(request.clone()));
        let expected_result = match expected {
            Some(value) if value != pty_value => TakeResult::Conflict,
            _ => TakeResult::Taken,
        };
        prop_assert_eq!(first, ControlOutcome::Take {
            result: expected_result,
            broadcast_change: expected_result == TakeResult::Taken,
        });
        if expected_result == TakeResult::Taken && expected.is_some() {
            // Reusing the guarded restart-resume ticket after the first take is a conflict.
            let second = state.apply(ControlOp::Take(request));
            prop_assert_eq!(second, ControlOutcome::Take {
                result: TakeResult::Conflict,
                broadcast_change: false,
            });
        }
    }
}
