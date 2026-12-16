use std::sync::{Mutex, MutexGuard, RwLock, RwLockReadGuard, RwLockWriteGuard};
use std::thread;

use sigo_types::sync::{MutexExt, RwLockExt};

#[test]
fn a_poisoned_mutex_still_returns_the_native_guard() {
    let lock = Mutex::new(1);
    let poisoner = thread::scope(|s| {
        s.spawn(|| {
            let _guard = lock.lock().unwrap();
            panic!("poison");
        })
        .join()
    });
    assert!(poisoner.is_err() && lock.is_poisoned());
    let mut guard: MutexGuard<'_, i32> = lock.lock_unpoisoned();
    *guard += 1;
    assert_eq!(*guard, 2);
}

#[test]
fn a_poisoned_rwlock_still_returns_native_guards() {
    let lock = RwLock::new(1);
    let poisoner = thread::scope(|s| {
        s.spawn(|| {
            let _guard = lock.write().unwrap();
            panic!("poison");
        })
        .join()
    });
    assert!(poisoner.is_err() && lock.is_poisoned());
    {
        let mut guard: RwLockWriteGuard<'_, i32> = lock.write_unpoisoned();
        *guard += 1;
    }
    let guard: RwLockReadGuard<'_, i32> = lock.read_unpoisoned();
    assert_eq!(*guard, 2);
}
