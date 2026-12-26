use crate::composition::{CompositionRoot, ensure_lifecycle_bridge, root};
use nsh_core::prelude::{Signal, signal, spawn};

/// Subscribe before reading the initial value to avoid missing concurrent changes.
pub(super) fn shell_signal<T>(
    subscribe: impl FnOnce(&CompositionRoot) -> tokio::sync::watch::Receiver<T>,
    fallback: impl FnOnce() -> T,
) -> Signal<T>
where
    T: Clone + PartialEq + Send + Sync + 'static,
{
    let Ok(active) = root() else {
        return signal(fallback());
    };
    ensure_lifecycle_bridge(&active.store);
    let mut rx = subscribe(active);
    let initial = rx.borrow_and_update().clone();
    watch_signal(initial, rx)
}

/// Creates an equality-checked NSH `signal<T: PartialEq>` backed by a Tokio `watch::Receiver`.
///
/// Uses `sig.set(next)` instead of `global::<T>()` or `update()` so identical snapshots emit zero
/// QuickJS notifications (ADR-0087, SIGO-1104).
pub(super) fn root_signal<T>(
    subscribe: impl FnOnce(&CompositionRoot) -> (T, tokio::sync::watch::Receiver<T>),
) -> Signal<T>
where
    T: Default + Clone + PartialEq + Send + Sync + 'static,
{
    let Ok(active) = root() else {
        return signal(T::default());
    };
    ensure_lifecycle_bridge(&active.store);
    let (initial, rx) = subscribe(active);
    watch_signal(initial, rx)
}

pub(super) fn latest<T>(
    subscribe: impl FnOnce(&CompositionRoot) -> tokio::sync::watch::Receiver<T>,
    fallback: T,
) -> Signal<T>
where
    T: Clone + PartialEq + Send + Sync + 'static,
{
    let Ok(active) = root() else {
        return signal(fallback);
    };
    let mut rx = subscribe(active);
    let initial = rx.borrow_and_update().clone();
    watch_signal(initial, rx)
}

pub(super) fn watch_signal<T>(initial: T, mut rx: tokio::sync::watch::Receiver<T>) -> Signal<T>
where
    T: Clone + PartialEq + Send + Sync + 'static,
{
    let sig = signal(initial);
    drop(spawn(async move {
        while rx.changed().await.is_ok() {
            let next = rx.borrow_and_update().clone();
            sig.set(next);
        }
    }));
    sig
}

/// Convert client snapshots at the signal boundary, including the first update.
pub(super) fn mapped_signal<T, V>(
    subscribe: impl FnOnce(&CompositionRoot) -> tokio::sync::watch::Receiver<T>,
) -> Signal<V>
where
    T: Clone + Send + Sync + 'static,
    V: Default + From<T> + Clone + PartialEq + Send + Sync + 'static,
{
    let Ok(active) = root() else {
        return signal(V::default());
    };
    ensure_lifecycle_bridge(&active.store);
    let mut rx = subscribe(active);
    let sig = signal(rx.borrow_and_update().clone().into());
    drop(spawn(async move {
        while rx.changed().await.is_ok() {
            sig.set(rx.borrow_and_update().clone().into());
        }
    }));
    sig
}

/// Subscribe before reading the initial slice so a concurrent update cannot be missed.
pub(super) fn slice_signal<T, V>(slices: Option<sigo_shell_client::SliceReceiver<T>>) -> Signal<V>
where
    T: Clone + PartialEq + Send + Sync + 'static,
    V: Default + From<T> + Clone + PartialEq + Send + Sync + 'static,
{
    let Some(mut slices) = slices else {
        return signal(V::default());
    };
    let sig = signal(slices.borrow_and_update_clone().into());
    drop(spawn(async move {
        while slices.changed().await.is_ok() {
            sig.set(slices.borrow_and_update_clone().into());
        }
    }));
    sig
}
