//! Demand-driven, shared per-root local recursive filesystem watcher (ADR-0038, SIGO-423, SIGO-858).
//!
//! - One OS subscription per watched canonical root path, reference-counted across active clients.
//! - Zero idle wakeups: stops and releases the OS watcher immediately when the last client leaves.
//! - Uses runtime-loaded macOS FSEvents (`dlopen` so `otool -L` never links CoreFoundation/CoreServices
//!   into cold CLI startup) and Linux `libc::inotify` with zero additional Cargo crates.
//! - Ignores `.git/objects`, `.git/logs`, and Git-ignored directories (`git ls-files --others --ignored --exclude-standard --directory`).
//! - Coalesces bursts over 75 ms into strictly monotonic `seq`-ordered notifications.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use sigo_protocol::files::v1::{FilesRootKind, FilesWatchEventKind, FilesWatchFileChange};
use tokio::sync::{mpsc, oneshot, watch};

use crate::files::FilesError;
use crate::files::local_source::{ResolvedLocalRoot, run_readonly_git};
use crate::files::paths::{to_posix_relative, validate_relative_path};

/// Server-side coalescing window for batching rapid filesystem events (ADR-0038).
pub const FILES_WATCH_COALESCE_MS: u64 = 75;
/// Maximum coalesced directory notices carried in a single watch event.
pub const FILES_WATCH_MAX_DIRS_PER_EVENT: usize = 512;
/// Maximum coalesced file changes carried in a single watch event.
pub const FILES_WATCH_MAX_FILES_PER_EVENT: usize = 2_000;
/// Maximum concurrent active root watch subscriptions per session.
pub const FILES_MAX_ACTIVE_WATCHES: usize = 16;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GitPathClass {
    Head,
    Meta,
    Ignore,
}

#[derive(Debug, Clone)]
pub struct RawFsEvent {
    pub path: PathBuf,
    pub kind: FilesWatchEventKind,
    pub overflow: bool,
}

#[derive(Debug, Clone)]
pub struct WatchNotification {
    pub root_handle: String,
    pub root_path: PathBuf,
    pub seq: u64,
    pub dirs: Vec<String>,
    pub files: Vec<FilesWatchFileChange>,
    pub git_meta_changed: bool,
    pub changes_changed: bool,
    /// `Some(Some(b))` = branch changed to `b`, `Some(None)` = detached HEAD, `None` = unchanged.
    pub branch: Option<Option<String>>,
    pub overflow: bool,
}

/// Classifies a root-relative `.git` path into HEAD, metadata, or ignored churn.
pub fn classify_git_path(rel_path: &str) -> GitPathClass {
    if rel_path == ".git"
        || rel_path == ".git/objects"
        || rel_path.starts_with(".git/objects/")
        || rel_path == ".git/logs"
        || rel_path.starts_with(".git/logs/")
        || rel_path.ends_with(".lock")
    {
        return GitPathClass::Ignore;
    }
    if rel_path == ".git/HEAD" {
        return GitPathClass::Head;
    }
    if rel_path == ".git/index"
        || rel_path == ".git/packed-refs"
        || rel_path.starts_with(".git/refs/")
        || rel_path == ".git/MERGE_HEAD"
        || rel_path == ".git/REBASE_HEAD"
        || rel_path == ".git/CHERRY_PICK_HEAD"
        || rel_path == ".git/ORIG_HEAD"
    {
        return GitPathClass::Meta;
    }
    GitPathClass::Ignore
}

/// Returns `true` if `rel_path` equals or lies inside any ignored directory prefix.
pub fn is_inside_ignored_dir(rel_path: &str, ignored_dirs: &HashSet<String>) -> bool {
    for dir in ignored_dirs {
        if rel_path == dir
            || (rel_path.len() > dir.len()
                && rel_path.starts_with(dir.as_str())
                && rel_path.as_bytes()[dir.len()] == b'/')
        {
            return true;
        }
    }
    false
}

/// Merges two consecutive watch event kinds for the same file within a coalescing window.
pub fn merge_event_kind(
    previous: Option<FilesWatchEventKind>,
    next: FilesWatchEventKind,
) -> FilesWatchEventKind {
    match (previous, next) {
        (None, n) => n,
        (Some(FilesWatchEventKind::Create), FilesWatchEventKind::Update) => {
            FilesWatchEventKind::Create
        }
        (Some(FilesWatchEventKind::Delete), FilesWatchEventKind::Create) => {
            FilesWatchEventKind::Update
        }
        (_, n) => n,
    }
}

/// Returns the canonical root-relative POSIX parent directory (`""` for root-level entries).
pub fn parent_relative_dir(relative_path: &str) -> &str {
    match relative_path.rfind('/') {
        Some(idx) if idx > 0 => &relative_path[..idx],
        _ => "",
    }
}

async fn resolve_ignored_directories(
    root_path: &Path,
    cancel: &mut watch::Receiver<bool>,
) -> Result<Vec<String>, FilesError> {
    let out = run_readonly_git(
        &[
            "ls-files",
            "-z",
            "--others",
            "--ignored",
            "--exclude-standard",
            "--directory",
        ],
        root_path,
        None,
        Duration::from_secs(5),
        cancel,
    )
    .await?;
    let Some(stdout) = out else {
        return Ok(Vec::new());
    };
    let mut dirs = Vec::new();
    for raw in stdout.split(|&b| b == 0) {
        if raw.is_empty() || !raw.ends_with(b"/") {
            continue;
        }
        let s = String::from_utf8_lossy(&raw[..raw.len() - 1]);
        if let Ok(valid) = validate_relative_path(&s)
            && !valid.is_empty()
        {
            dirs.push(valid.to_owned());
        }
    }
    Ok(dirs)
}

async fn read_current_branch(root_path: &Path) -> Option<String> {
    let (_tx, mut cancel) = watch::channel(false);
    let out = run_readonly_git(
        &["symbolic-ref", "--quiet", "--short", "HEAD"],
        root_path,
        None,
        Duration::from_secs(2),
        &mut cancel,
    )
    .await
    .ok()
    .flatten()?;
    let trimmed = String::from_utf8_lossy(&out).trim().to_owned();
    (!trimmed.is_empty()).then_some(trimmed)
}

// ============================================================================
// Platform OS watcher implementations (macOS dlopen FSEvents / Linux inotify)
// ============================================================================

struct OsWatcherHandle {
    #[cfg(target_os = "macos")]
    _inner: macos::MacOsWatcher,
    #[cfg(target_os = "linux")]
    _inner: linux::LinuxInotifyWatcher,
}

impl OsWatcherHandle {
    fn start(
        root_path: &Path,
        is_git: bool,
        ignored_dirs: &HashSet<String>,
        tx: mpsc::UnboundedSender<RawFsEvent>,
    ) -> Result<Self, FilesError> {
        #[cfg(target_os = "macos")]
        {
            let _inner = macos::MacOsWatcher::start(root_path, is_git, ignored_dirs, tx)?;
            Ok(Self { _inner })
        }
        #[cfg(target_os = "linux")]
        {
            let _inner = linux::LinuxInotifyWatcher::start(root_path, is_git, ignored_dirs, tx)?;
            Ok(Self { _inner })
        }
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        {
            let _ = (root_path, is_git, ignored_dirs, tx);
            Err(FilesError::unavailable(
                "Filesystem watching is not supported on this platform.",
            ))
        }
    }
}

/// Lightweight recursive OS directory watcher reusing `OsWatcherHandle` (macOS dlopen FSEvents /
/// Linux inotify) without Git filtering, intended for local transcript and presence watching.
pub(crate) struct RawDirectoryWatcher {
    _inner: OsWatcherHandle,
}

impl RawDirectoryWatcher {
    pub(crate) fn start(
        root_path: &Path,
    ) -> Result<(Self, mpsc::UnboundedReceiver<RawFsEvent>), FilesError> {
        let canonical =
            std::fs::canonicalize(root_path).unwrap_or_else(|_| root_path.to_path_buf());
        let (tx, rx) = mpsc::unbounded_channel();
        let ignored = HashSet::new();
        let inner = OsWatcherHandle::start(&canonical, false, &ignored, tx)?;
        Ok((Self { _inner: inner }, rx))
    }
}

#[cfg(target_os = "macos")]
mod macos {
    use std::collections::HashSet;
    use std::ffi::{CStr, CString, c_char, c_void};
    use std::path::{Path, PathBuf};
    use std::ptr;
    use std::sync::{Arc, OnceLock};

    use sigo_protocol::files::v1::FilesWatchEventKind;
    use tokio::sync::mpsc;

    use super::{RawFsEvent, is_inside_ignored_dir};
    use crate::files::FilesError;
    use crate::files::paths::to_posix_relative;

    type CFTypeRef = *const c_void;
    type CFAllocatorRef = *const c_void;
    type CFStringRef = *const c_void;
    type CFArrayRef = *const c_void;
    type CFIndex = isize;
    type FSEventStreamRef = *mut c_void;
    type DispatchQueueT = *mut c_void;

    const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;
    const K_FS_EVENT_STREAM_EVENT_ID_SINCE_NOW: u64 = 0xFFFF_FFFF_FFFF_FFFF;
    const K_FS_EVENT_STREAM_CREATE_FLAG_NO_DEFER: u32 = 0x0000_0002;
    const K_FS_EVENT_STREAM_CREATE_FLAG_FILE_EVENTS: u32 = 0x0000_0010;

    const K_FLAG_MUST_SCAN_SUB_DIRS: u32 = 0x0000_0001;
    const K_FLAG_USER_DROPPED: u32 = 0x0000_0002;
    const K_FLAG_KERNEL_DROPPED: u32 = 0x0000_0004;
    const K_FLAG_ITEM_CREATED: u32 = 0x0000_0100;
    const K_FLAG_ITEM_MODIFIED: u32 = 0x0000_1000;
    const K_FLAG_ITEM_INODE_META_MOD: u32 = 0x0000_0400;

    type FSEventStreamCallback = unsafe extern "C" fn(
        stream_ref: FSEventStreamRef,
        client_info: *mut c_void,
        num_events: usize,
        event_paths: *mut c_void,
        event_flags: *const u32,
        event_ids: *const u64,
    );

    #[repr(C)]
    struct FSEventStreamContext {
        version: CFIndex,
        info: *mut c_void,
        retain: Option<unsafe extern "C" fn(*const c_void) -> *const c_void>,
        release: Option<unsafe extern "C" fn(*const c_void)>,
        copy_description: Option<unsafe extern "C" fn(*const c_void) -> CFStringRef>,
    }

    struct FsEventsSymbols {
        cf_string_create_with_bytes:
            unsafe extern "C" fn(CFAllocatorRef, *const u8, CFIndex, u32, u8) -> CFStringRef,
        cf_array_create: unsafe extern "C" fn(
            CFAllocatorRef,
            *const *const c_void,
            CFIndex,
            *const c_void,
        ) -> CFArrayRef,
        cf_release: unsafe extern "C" fn(CFTypeRef),
        cf_array_callbacks: *const c_void,
        fs_event_stream_create: unsafe extern "C" fn(
            CFAllocatorRef,
            FSEventStreamCallback,
            *const FSEventStreamContext,
            CFArrayRef,
            u64,
            f64,
            u32,
        ) -> FSEventStreamRef,
        fs_event_stream_set_exclusion_paths:
            Option<unsafe extern "C" fn(FSEventStreamRef, CFArrayRef) -> u8>,
        fs_event_stream_set_dispatch_queue: unsafe extern "C" fn(FSEventStreamRef, DispatchQueueT),
        fs_event_stream_start: unsafe extern "C" fn(FSEventStreamRef) -> u8,
        fs_event_stream_stop: unsafe extern "C" fn(FSEventStreamRef),
        fs_event_stream_invalidate: unsafe extern "C" fn(FSEventStreamRef),
        fs_event_stream_release: unsafe extern "C" fn(FSEventStreamRef),
        dispatch_queue_create: unsafe extern "C" fn(*const c_char, *const c_void) -> DispatchQueueT,
        dispatch_release: unsafe extern "C" fn(DispatchQueueT),
    }

    // SAFETY: Function pointers and immutable Apple framework constants are process-global and thread-safe.
    unsafe impl Send for FsEventsSymbols {}
    // SAFETY: Function pointers and immutable Apple framework constants are process-global and thread-safe.
    unsafe impl Sync for FsEventsSymbols {}

    fn dlsym_raw(handle: *mut c_void, name: &CStr) -> Result<*mut c_void, String> {
        // SAFETY: `handle` is a valid `dlopen` handle or `RTLD_DEFAULT`, `name` is static NUL-terminated.
        let sym = unsafe { libc::dlsym(handle, name.as_ptr()) };
        if sym.is_null() {
            Err(format!("missing macOS symbol: {}", name.to_string_lossy()))
        } else {
            Ok(sym)
        }
    }

    fn load_symbols() -> Result<&'static FsEventsSymbols, FilesError> {
        static SYMBOLS: OnceLock<Result<FsEventsSymbols, String>> = OnceLock::new();
        let loaded = SYMBOLS.get_or_init(|| {
            const CF_PATH: &CStr =
                c"/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation";
            const CS_PATH: &CStr =
                c"/System/Library/Frameworks/CoreServices.framework/CoreServices";
            // SAFETY: Static NUL-terminated framework paths passed to `dlopen` lazily so `otool -L` stays clean.
            let cf = unsafe { libc::dlopen(CF_PATH.as_ptr(), libc::RTLD_LAZY) };
            if cf.is_null() {
                return Err("failed to dlopen CoreFoundation.framework".to_owned());
            }
            // SAFETY: Static NUL-terminated framework path passed to `dlopen` lazily.
            let cs = unsafe { libc::dlopen(CS_PATH.as_ptr(), libc::RTLD_LAZY) };
            if cs.is_null() {
                return Err("failed to dlopen CoreServices.framework".to_owned());
            }
            // SAFETY: Each `transmute` casts a resolved Apple ABI symbol to its exact documented C signature.
            unsafe {
                let set_excl = libc::dlsym(cs, c"FSEventStreamSetExclusionPaths".as_ptr());
                Ok(FsEventsSymbols {
                    cf_string_create_with_bytes: std::mem::transmute::<
                        *mut c_void,
                        unsafe extern "C" fn(
                            CFAllocatorRef,
                            *const u8,
                            CFIndex,
                            u32,
                            u8,
                        ) -> CFStringRef,
                    >(dlsym_raw(
                        cf,
                        c"CFStringCreateWithBytes",
                    )?),
                    cf_array_create: std::mem::transmute::<
                        *mut c_void,
                        unsafe extern "C" fn(
                            CFAllocatorRef,
                            *const *const c_void,
                            CFIndex,
                            *const c_void,
                        ) -> CFArrayRef,
                    >(dlsym_raw(cf, c"CFArrayCreate")?),
                    cf_release: std::mem::transmute::<*mut c_void, unsafe extern "C" fn(CFTypeRef)>(
                        dlsym_raw(cf, c"CFRelease")?,
                    ),
                    cf_array_callbacks: dlsym_raw(cf, c"kCFTypeArrayCallBacks")? as *const c_void,
                    fs_event_stream_create: std::mem::transmute::<
                        *mut c_void,
                        unsafe extern "C" fn(
                            CFAllocatorRef,
                            FSEventStreamCallback,
                            *const FSEventStreamContext,
                            CFArrayRef,
                            u64,
                            f64,
                            u32,
                        ) -> FSEventStreamRef,
                    >(dlsym_raw(
                        cs,
                        c"FSEventStreamCreate",
                    )?),
                    fs_event_stream_set_exclusion_paths: if set_excl.is_null() {
                        None
                    } else {
                        Some(std::mem::transmute::<
                            *mut c_void,
                            unsafe extern "C" fn(FSEventStreamRef, CFArrayRef) -> u8,
                        >(set_excl))
                    },
                    fs_event_stream_set_dispatch_queue: std::mem::transmute::<
                        *mut c_void,
                        unsafe extern "C" fn(FSEventStreamRef, DispatchQueueT),
                    >(dlsym_raw(
                        cs,
                        c"FSEventStreamSetDispatchQueue",
                    )?),
                    fs_event_stream_start: std::mem::transmute::<
                        *mut c_void,
                        unsafe extern "C" fn(FSEventStreamRef) -> u8,
                    >(dlsym_raw(
                        cs,
                        c"FSEventStreamStart",
                    )?),
                    fs_event_stream_stop: std::mem::transmute::<
                        *mut c_void,
                        unsafe extern "C" fn(FSEventStreamRef),
                    >(dlsym_raw(
                        cs,
                        c"FSEventStreamStop",
                    )?),
                    fs_event_stream_invalidate: std::mem::transmute::<
                        *mut c_void,
                        unsafe extern "C" fn(FSEventStreamRef),
                    >(dlsym_raw(
                        cs,
                        c"FSEventStreamInvalidate",
                    )?),
                    fs_event_stream_release: std::mem::transmute::<
                        *mut c_void,
                        unsafe extern "C" fn(FSEventStreamRef),
                    >(dlsym_raw(
                        cs,
                        c"FSEventStreamRelease",
                    )?),
                    dispatch_queue_create: std::mem::transmute::<
                        *mut c_void,
                        unsafe extern "C" fn(*const c_char, *const c_void) -> DispatchQueueT,
                    >(dlsym_raw(
                        libc::RTLD_DEFAULT,
                        c"dispatch_queue_create",
                    )?),
                    dispatch_release: std::mem::transmute::<
                        *mut c_void,
                        unsafe extern "C" fn(DispatchQueueT),
                    >(dlsym_raw(
                        libc::RTLD_DEFAULT,
                        c"dispatch_release",
                    )?),
                })
            }
        });
        loaded
            .as_ref()
            .map_err(|msg| FilesError::unavailable(format!("FSEvents unavailable: {msg}")))
    }

    struct CallbackContext {
        root_path: PathBuf,
        ignored_dirs: HashSet<String>,
        tx: mpsc::UnboundedSender<RawFsEvent>,
    }

    unsafe extern "C" fn release_context(info: *const c_void) {
        if !info.is_null() {
            // SAFETY: `info` was produced by `Arc::into_raw` when creating the FSEventStreamContext
            // and Apple guarantees `release` is invoked once after the stream is fully invalidated.
            unsafe {
                let _ = Arc::from_raw(info as *const CallbackContext);
            }
        }
    }

    unsafe extern "C" fn fs_event_callback(
        _stream_ref: FSEventStreamRef,
        client_info: *mut c_void,
        num_events: usize,
        event_paths: *mut c_void,
        event_flags: *const u32,
        _event_ids: *const u64,
    ) {
        if client_info.is_null() || event_paths.is_null() || event_flags.is_null() {
            return;
        }
        // SAFETY: `client_info` is a live `Arc<CallbackContext>` held by the FSEventStream until `release`.
        let ctx = unsafe { &*(client_info as *const CallbackContext) };
        // SAFETY: Without `UseCFTypes`, macOS passes `char**` and `uint32_t*` of length `num_events`.
        let paths =
            unsafe { std::slice::from_raw_parts(event_paths as *const *const c_char, num_events) };
        // SAFETY: `event_flags` has `num_events` elements.
        let flags = unsafe { std::slice::from_raw_parts(event_flags, num_events) };

        for i in 0..num_events {
            let flag = flags[i];
            let c_ptr = paths[i];
            if c_ptr.is_null() {
                continue;
            }
            // SAFETY: macOS guarantees each path pointer is a valid NUL-terminated UTF-8 path string.
            let path_str = unsafe { CStr::from_ptr(c_ptr) }.to_string_lossy();
            let path_buf = PathBuf::from(path_str.as_ref());

            let overflow = (flag
                & (K_FLAG_MUST_SCAN_SUB_DIRS | K_FLAG_USER_DROPPED | K_FLAG_KERNEL_DROPPED))
                != 0;
            if overflow {
                let _ = ctx.tx.send(RawFsEvent {
                    path: path_buf,
                    kind: FilesWatchEventKind::Update,
                    overflow: true,
                });
                continue;
            }

            // Fast pre-filter inside callback so large ignored trees (`node_modules/`) avoid queue traffic.
            if let Some(rel) = to_posix_relative(&ctx.root_path, &path_buf)
                && is_inside_ignored_dir(&rel, &ctx.ignored_dirs)
            {
                continue;
            }

            let exists = std::fs::symlink_metadata(&path_buf).is_ok();
            let kind = if !exists {
                FilesWatchEventKind::Delete
            } else if (flag & (K_FLAG_ITEM_MODIFIED | K_FLAG_ITEM_INODE_META_MOD)) != 0 {
                if (flag & K_FLAG_ITEM_CREATED) != 0 && (flag & K_FLAG_ITEM_MODIFIED) == 0 {
                    FilesWatchEventKind::Create
                } else {
                    FilesWatchEventKind::Update
                }
            } else if (flag & K_FLAG_ITEM_CREATED) != 0 {
                FilesWatchEventKind::Create
            } else {
                FilesWatchEventKind::Update
            };

            let _ = ctx.tx.send(RawFsEvent {
                path: path_buf,
                kind,
                overflow: false,
            });
        }
    }

    fn make_cf_string(syms: &FsEventsSymbols, value: &str) -> Result<CFStringRef, FilesError> {
        let bytes = value.as_bytes();
        // SAFETY: `bytes` is valid UTF-8 memory of length `bytes.len()`.
        let s = unsafe {
            (syms.cf_string_create_with_bytes)(
                ptr::null(),
                bytes.as_ptr(),
                bytes.len() as CFIndex,
                K_CF_STRING_ENCODING_UTF8,
                0,
            )
        };
        if s.is_null() {
            return Err(FilesError::unavailable("Failed to allocate CFString."));
        }
        Ok(s)
    }

    pub struct MacOsWatcher {
        stream: FSEventStreamRef,
        queue: DispatchQueueT,
        syms: &'static FsEventsSymbols,
    }

    // SAFETY: `FSEventStreamRef` and `DispatchQueueT` are stopped/invalidated/released on drop from any thread.
    unsafe impl Send for MacOsWatcher {}
    // SAFETY: `MacOsWatcher` has no shared interior mutation; only owned and dropped once.
    unsafe impl Sync for MacOsWatcher {}

    impl MacOsWatcher {
        pub fn start(
            root_path: &Path,
            is_git: bool,
            ignored_dirs: &HashSet<String>,
            tx: mpsc::UnboundedSender<RawFsEvent>,
        ) -> Result<Self, FilesError> {
            let syms = load_symbols()?;
            let root_str = root_path.to_string_lossy();
            let cf_root = make_cf_string(syms, &root_str)?;
            let values = [cf_root];
            // SAFETY: `values` holds 1 valid CFStringRef and `cf_array_callbacks` is `kCFTypeArrayCallBacks`.
            let paths_array = unsafe {
                (syms.cf_array_create)(ptr::null(), values.as_ptr(), 1, syms.cf_array_callbacks)
            };
            // SAFETY: `cf_root` is retained by `paths_array`; release our temporary reference.
            unsafe { (syms.cf_release)(cf_root) };
            if paths_array.is_null() {
                return Err(FilesError::unavailable(
                    "Failed to create CFArray for FSEvents.",
                ));
            }

            let ctx = Arc::new(CallbackContext {
                root_path: root_path.to_path_buf(),
                ignored_dirs: ignored_dirs.clone(),
                tx,
            });
            let raw_ctx = Arc::into_raw(ctx) as *mut c_void;
            let fs_ctx = FSEventStreamContext {
                version: 0,
                info: raw_ctx,
                retain: None,
                release: Some(release_context),
                copy_description: None,
            };

            // SAFETY: All pointers are valid; CoreServices adopts `raw_ctx` via `release_context`.
            let stream = unsafe {
                (syms.fs_event_stream_create)(
                    ptr::null(),
                    fs_event_callback,
                    &fs_ctx,
                    paths_array,
                    K_FS_EVENT_STREAM_EVENT_ID_SINCE_NOW,
                    0.025,
                    K_FS_EVENT_STREAM_CREATE_FLAG_FILE_EVENTS
                        | K_FS_EVENT_STREAM_CREATE_FLAG_NO_DEFER,
                )
            };
            // SAFETY: `paths_array` is copied by `FSEventStreamCreate`.
            unsafe { (syms.cf_release)(paths_array) };
            if stream.is_null() {
                // SAFETY: Stream creation failed, so `release_context` was not invoked; reclaim Arc.
                unsafe {
                    let _ = Arc::from_raw(raw_ctx as *const CallbackContext);
                }
                return Err(FilesError::unavailable("FSEventStreamCreate failed."));
            }

            // Exclude up to 8 top-level noisy directories in fseventsd directly (macOS cap is 8).
            if let Some(set_excl) = syms.fs_event_stream_set_exclusion_paths {
                let mut excl_paths: Vec<String> = Vec::new();
                if is_git {
                    excl_paths.push(
                        root_path
                            .join(".git/objects")
                            .to_string_lossy()
                            .into_owned(),
                    );
                    excl_paths.push(root_path.join(".git/logs").to_string_lossy().into_owned());
                }
                let mut sorted_ignored: Vec<&String> = ignored_dirs.iter().collect();
                sorted_ignored.sort();
                for dir in sorted_ignored {
                    if excl_paths.len() >= 8 {
                        break;
                    }
                    excl_paths.push(root_path.join(dir).to_string_lossy().into_owned());
                }
                if !excl_paths.is_empty() {
                    let mut cf_strs = Vec::with_capacity(excl_paths.len());
                    for p in &excl_paths {
                        if let Ok(cf_s) = make_cf_string(syms, p) {
                            cf_strs.push(cf_s);
                        }
                    }
                    if !cf_strs.is_empty() {
                        // SAFETY: `cf_strs` contains valid CFStringRefs.
                        let excl_arr = unsafe {
                            (syms.cf_array_create)(
                                ptr::null(),
                                cf_strs.as_ptr(),
                                cf_strs.len() as CFIndex,
                                syms.cf_array_callbacks,
                            )
                        };
                        for s in cf_strs {
                            // SAFETY: Release temporary CFStringRef references.
                            unsafe { (syms.cf_release)(s) };
                        }
                        if !excl_arr.is_null() {
                            // SAFETY: Valid stream and CFArrayRef of CFStringRefs.
                            let _ = unsafe { set_excl(stream, excl_arr) };
                            // SAFETY: Release exclusion array.
                            unsafe { (syms.cf_release)(excl_arr) };
                        }
                    }
                }
            }

            let label = CString::new("sh.sigo.files.watch").expect("static label");
            // SAFETY: Valid NUL-terminated label, null attr creates a serial GCD queue.
            let queue = unsafe { (syms.dispatch_queue_create)(label.as_ptr(), ptr::null()) };
            if queue.is_null() {
                // SAFETY: Release stream before returning error.
                unsafe { (syms.fs_event_stream_release)(stream) };
                return Err(FilesError::unavailable("Failed to create dispatch queue."));
            }

            // SAFETY: Valid stream and queue.
            unsafe { (syms.fs_event_stream_set_dispatch_queue)(stream, queue) };
            // SAFETY: Valid scheduled stream.
            let started = unsafe { (syms.fs_event_stream_start)(stream) };
            if started == 0 {
                // SAFETY: Clean up unstarted stream and queue.
                unsafe {
                    (syms.fs_event_stream_invalidate)(stream);
                    (syms.fs_event_stream_release)(stream);
                    (syms.dispatch_release)(queue);
                }
                return Err(FilesError::unavailable("FSEventStreamStart failed."));
            }

            Ok(Self {
                stream,
                queue,
                syms,
            })
        }
    }

    impl Drop for MacOsWatcher {
        fn drop(&mut self) {
            // SAFETY: Stop, invalidate (disassociating dispatch queue), release stream (which triggers
            // `release_context` once all in-flight callbacks finish), and release our queue reference.
            unsafe {
                (self.syms.fs_event_stream_stop)(self.stream);
                (self.syms.fs_event_stream_invalidate)(self.stream);
                (self.syms.fs_event_stream_release)(self.stream);
                (self.syms.dispatch_release)(self.queue);
            }
        }
    }
}

#[cfg(target_os = "linux")]
mod linux {
    use std::collections::{HashMap, HashSet};
    use std::ffi::{CStr, CString};
    use std::fs;
    use std::os::unix::ffi::OsStrExt;
    use std::path::{Path, PathBuf};
    use std::thread::JoinHandle;

    use sigo_protocol::files::v1::FilesWatchEventKind;
    use tokio::sync::mpsc;

    use super::{RawFsEvent, is_inside_ignored_dir};
    use crate::files::FilesError;
    use crate::files::paths::to_posix_relative;

    const WATCH_MASK: u32 = libc::IN_CREATE
        | libc::IN_DELETE
        | libc::IN_MODIFY
        | libc::IN_CLOSE_WRITE
        | libc::IN_MOVED_FROM
        | libc::IN_MOVED_TO
        | libc::IN_ATTRIB;

    pub struct LinuxInotifyWatcher {
        wake_write_fd: i32,
        thread: Option<JoinHandle<()>>,
    }

    fn should_skip_dir(
        root_path: &Path,
        dir: &Path,
        is_git: bool,
        ignored: &HashSet<String>,
    ) -> bool {
        let Some(rel) = to_posix_relative(root_path, dir) else {
            return false;
        };
        if is_git
            && (rel == ".git/objects"
                || rel.starts_with(".git/objects/")
                || rel == ".git/logs"
                || rel.starts_with(".git/logs/"))
        {
            return true;
        }
        is_inside_ignored_dir(&rel, ignored)
    }

    fn add_watch_recursive(
        inotify_fd: i32,
        root_path: &Path,
        dir: &Path,
        is_git: bool,
        ignored: &HashSet<String>,
        wd_to_path: &mut HashMap<i32, PathBuf>,
    ) {
        if should_skip_dir(root_path, dir, is_git, ignored) {
            return;
        }
        let Ok(c_path) = CString::new(dir.as_os_str().as_bytes()) else {
            return;
        };
        // SAFETY: `inotify_fd` is a valid inotify descriptor and `c_path` is NUL-terminated.
        let wd = unsafe { libc::inotify_add_watch(inotify_fd, c_path.as_ptr(), WATCH_MASK) };
        if wd < 0 {
            return;
        }
        wd_to_path.insert(wd, dir.to_path_buf());
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if ft.is_dir() && !ft.is_symlink() {
                add_watch_recursive(
                    inotify_fd,
                    root_path,
                    &entry.path(),
                    is_git,
                    ignored,
                    wd_to_path,
                );
            }
        }
    }

    impl LinuxInotifyWatcher {
        pub fn start(
            root_path: &Path,
            is_git: bool,
            ignored_dirs: &HashSet<String>,
            tx: mpsc::UnboundedSender<RawFsEvent>,
        ) -> Result<Self, FilesError> {
            // SAFETY: `inotify_init1` is a standard Linux syscall.
            let inotify_fd = unsafe { libc::inotify_init1(libc::IN_NONBLOCK | libc::IN_CLOEXEC) };
            if inotify_fd < 0 {
                return Err(FilesError::unavailable("inotify_init1 failed."));
            }
            let mut pipe_fds = [0i32; 2];
            // SAFETY: `pipe2` initializes both elements of `pipe_fds`.
            if unsafe { libc::pipe2(pipe_fds.as_mut_ptr(), libc::O_NONBLOCK | libc::O_CLOEXEC) }
                != 0
            {
                // SAFETY: Close `inotify_fd` on error.
                unsafe { libc::close(inotify_fd) };
                return Err(FilesError::unavailable("pipe2 failed."));
            }
            let (wake_read_fd, wake_write_fd) = (pipe_fds[0], pipe_fds[1]);
            let root_owned = root_path.to_path_buf();
            let ignored_owned = ignored_dirs.clone();

            let mut wd_to_path = HashMap::new();
            add_watch_recursive(
                inotify_fd,
                &root_owned,
                &root_owned,
                is_git,
                &ignored_owned,
                &mut wd_to_path,
            );

            let thread = std::thread::Builder::new()
                .name("sigo-files-inotify".to_owned())
                .spawn(move || {
                    let mut buf = vec![0u8; 32 * 1024];
                    loop {
                        let mut pfds = [
                            libc::pollfd {
                                fd: inotify_fd,
                                events: libc::POLLIN,
                                revents: 0,
                            },
                            libc::pollfd {
                                fd: wake_read_fd,
                                events: libc::POLLIN,
                                revents: 0,
                            },
                        ];
                        // SAFETY: `pfds` is a valid 2-element array; blocks with zero wakeups when idle.
                        let rc = unsafe { libc::poll(pfds.as_mut_ptr(), 2, -1) };
                        if rc < 0 {
                            let err = std::io::Error::last_os_error();
                            if err.kind() == std::io::ErrorKind::Interrupted {
                                continue;
                            }
                            break;
                        }
                        if (pfds[1].revents & libc::POLLIN) != 0 {
                            break;
                        }
                        if (pfds[0].revents & libc::POLLIN) == 0 {
                            continue;
                        }
                        loop {
                            // SAFETY: Reading from valid non-blocking `inotify_fd` into `buf`.
                            let n = unsafe {
                                libc::read(inotify_fd, buf.as_mut_ptr().cast(), buf.len())
                            };
                            if n <= 0 {
                                break;
                            }
                            let len = n as usize;
                            let mut offset = 0usize;
                            let hdr_size = std::mem::size_of::<libc::inotify_event>();
                            while offset + hdr_size <= len {
                                // SAFETY: `offset + hdr_size <= len`; read unaligned `inotify_event`.
                                let ev = unsafe {
                                    std::ptr::read_unaligned(
                                        buf.as_ptr().add(offset) as *const libc::inotify_event
                                    )
                                };
                                let name_start = offset + hdr_size;
                                let name_end = (name_start + ev.len as usize).min(len);
                                offset = name_end;

                                if (ev.mask & libc::IN_Q_OVERFLOW) != 0 {
                                    let _ = tx.send(RawFsEvent {
                                        path: root_owned.clone(),
                                        kind: FilesWatchEventKind::Update,
                                        overflow: true,
                                    });
                                    continue;
                                }
                                let Some(parent_dir) = wd_to_path.get(&ev.wd).cloned() else {
                                    continue;
                                };
                                let name_slice = &buf[name_start..name_end];
                                let nul_pos = name_slice
                                    .iter()
                                    .position(|&b| b == 0)
                                    .unwrap_or(name_slice.len());
                                if nul_pos == 0 {
                                    continue;
                                }
                                let Ok(c_name) = CStr::from_bytes_with_nul(&name_slice[..=nul_pos])
                                else {
                                    continue;
                                };
                                let full_path = parent_dir.join(c_name.to_string_lossy().as_ref());

                                if (ev.mask & libc::IN_ISDIR) != 0
                                    && (ev.mask & (libc::IN_CREATE | libc::IN_MOVED_TO)) != 0
                                {
                                    add_watch_recursive(
                                        inotify_fd,
                                        &root_owned,
                                        &full_path,
                                        is_git,
                                        &ignored_owned,
                                        &mut wd_to_path,
                                    );
                                }

                                let kind = if (ev.mask & (libc::IN_DELETE | libc::IN_MOVED_FROM))
                                    != 0
                                {
                                    FilesWatchEventKind::Delete
                                } else if (ev.mask & (libc::IN_CREATE | libc::IN_MOVED_TO)) != 0 {
                                    FilesWatchEventKind::Create
                                } else {
                                    FilesWatchEventKind::Update
                                };

                                let _ = tx.send(RawFsEvent {
                                    path: full_path,
                                    kind,
                                    overflow: false,
                                });
                            }
                        }
                    }
                    // SAFETY: Close owned fds on exit.
                    unsafe {
                        libc::close(inotify_fd);
                        libc::close(wake_read_fd);
                    }
                })
                .map_err(|_| FilesError::unavailable("Failed to spawn inotify watcher thread."))?;

            Ok(Self {
                wake_write_fd,
                thread: Some(thread),
            })
        }
    }

    impl Drop for LinuxInotifyWatcher {
        fn drop(&mut self) {
            let byte = [1u8];
            // SAFETY: Signal poll loop to exit and close write end.
            unsafe {
                let _ = libc::write(self.wake_write_fd, byte.as_ptr().cast(), 1);
                libc::close(self.wake_write_fd);
            }
            if let Some(handle) = self.thread.take() {
                let _ = handle.join();
            }
        }
    }
}

// ============================================================================
// Reference-counted LocalFilesWatcher manager
// ============================================================================

type PassiveListener = Arc<dyn Fn(&WatchNotification) + Send + Sync>;
type ReleaseListener = Arc<dyn Fn(&Path) + Send + Sync>;

struct ActiveRootWatch {
    listeners: HashMap<u64, mpsc::UnboundedSender<WatchNotification>>,
    stop_tx: Option<oneshot::Sender<()>>,
}

struct WatcherInner {
    roots: Mutex<HashMap<PathBuf, ActiveRootWatch>>,
    passive_listeners: Mutex<HashMap<u64, PassiveListener>>,
    release_listeners: Mutex<HashMap<u64, ReleaseListener>>,
    next_id: AtomicU64,
}

/// Shared, reference-counted local worktree watcher (zero active resources when idle).
#[derive(Clone)]
pub struct LocalFilesWatcher {
    inner: Arc<WatcherInner>,
}

impl Default for LocalFilesWatcher {
    fn default() -> Self {
        Self::new()
    }
}

/// RAII subscription handle; dropping decrements ref-count and immediately releases the OS watcher at 0.
pub struct LocalWatchSubscription {
    root_path: PathBuf,
    listener_id: u64,
    rx: mpsc::UnboundedReceiver<WatchNotification>,
    inner: Arc<WatcherInner>,
}

impl LocalWatchSubscription {
    pub async fn recv(&mut self) -> Option<WatchNotification> {
        self.rx.recv().await
    }
}

impl Drop for LocalWatchSubscription {
    fn drop(&mut self) {
        let released = {
            let mut roots = self.inner.roots.lock().expect("watcher roots lock");
            if let Some(entry) = roots.get_mut(&self.root_path) {
                entry.listeners.remove(&self.listener_id);
                if entry.listeners.is_empty() {
                    if let Some(mut removed) = roots.remove(&self.root_path)
                        && let Some(stop_tx) = removed.stop_tx.take()
                    {
                        let _ = stop_tx.send(());
                    }
                    true
                } else {
                    false
                }
            } else {
                false
            }
        };
        if released {
            let callbacks: Vec<ReleaseListener> = self
                .inner
                .release_listeners
                .lock()
                .expect("release listeners lock")
                .values()
                .cloned()
                .collect();
            for cb in callbacks {
                cb(&self.root_path);
            }
        }
    }
}

impl LocalFilesWatcher {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(WatcherInner {
                roots: Mutex::new(HashMap::new()),
                passive_listeners: Mutex::new(HashMap::new()),
                release_listeners: Mutex::new(HashMap::new()),
                next_id: AtomicU64::new(1),
            }),
        }
    }

    pub fn active_root_count(&self) -> usize {
        self.inner.roots.lock().expect("watcher roots lock").len()
    }

    pub fn listener_count(&self, root_path: &Path) -> usize {
        self.inner
            .roots
            .lock()
            .expect("watcher roots lock")
            .get(root_path)
            .map_or(0, |e| e.listeners.len())
    }

    /// Registers a passive observer (e.g. agent write tracker) that does NOT retain OS watchers.
    pub fn on_event(&self, cb: PassiveListener) -> u64 {
        let id = self.inner.next_id.fetch_add(1, Ordering::Relaxed);
        self.inner
            .passive_listeners
            .lock()
            .expect("passive listeners lock")
            .insert(id, cb);
        id
    }

    /// Registers a passive callback fired when a root's last client leaves and OS watcher stops.
    pub fn on_root_released(&self, cb: ReleaseListener) -> u64 {
        let id = self.inner.next_id.fetch_add(1, Ordering::Relaxed);
        self.inner
            .release_listeners
            .lock()
            .expect("release listeners lock")
            .insert(id, cb);
        id
    }

    /// Subscribes to filesystem + Git metadata changes for `root`. Starts the OS watcher if first.
    pub async fn watch(
        &self,
        root_handle: String,
        resolved: &ResolvedLocalRoot,
        cancel: &mut watch::Receiver<bool>,
    ) -> Result<LocalWatchSubscription, FilesError> {
        if *cancel.borrow() {
            return Err(FilesError::cancelled());
        }
        let listener_id = self.inner.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::unbounded_channel();

        // Fast path: attach to an already active OS watcher for this canonical root.
        {
            let mut roots = self.inner.roots.lock().expect("watcher roots lock");
            if let Some(existing) = roots.get_mut(&resolved.root_path) {
                existing.listeners.insert(listener_id, tx);
                return Ok(LocalWatchSubscription {
                    root_path: resolved.root_path.clone(),
                    listener_id,
                    rx,
                    inner: Arc::clone(&self.inner),
                });
            }
        }

        // First subscriber for this root: resolve ignored directories before starting OS watcher.
        let is_git = resolved.kind == FilesRootKind::Git;
        let ignored_vec = if is_git {
            resolve_ignored_directories(&resolved.root_path, cancel).await?
        } else {
            Vec::new()
        };
        if *cancel.borrow() {
            return Err(FilesError::cancelled());
        }
        let ignored_dirs: HashSet<String> = ignored_vec.into_iter().collect();

        // Re-check race: another task might have started the watcher while we ran `git ls-files`.
        {
            let mut roots = self.inner.roots.lock().expect("watcher roots lock");
            if let Some(existing) = roots.get_mut(&resolved.root_path) {
                existing.listeners.insert(listener_id, tx);
                return Ok(LocalWatchSubscription {
                    root_path: resolved.root_path.clone(),
                    listener_id,
                    rx,
                    inner: Arc::clone(&self.inner),
                });
            }
        }

        let (raw_tx, raw_rx) = mpsc::unbounded_channel();
        let os_handle = OsWatcherHandle::start(&resolved.root_path, is_git, &ignored_dirs, raw_tx)?;
        let (stop_tx, stop_rx) = oneshot::channel();

        {
            let mut roots = self.inner.roots.lock().expect("watcher roots lock");
            if let Some(existing) = roots.get_mut(&resolved.root_path) {
                drop(os_handle);
                existing.listeners.insert(listener_id, tx);
                return Ok(LocalWatchSubscription {
                    root_path: resolved.root_path.clone(),
                    listener_id,
                    rx,
                    inner: Arc::clone(&self.inner),
                });
            }
            let mut listeners = HashMap::new();
            listeners.insert(listener_id, tx);
            roots.insert(
                resolved.root_path.clone(),
                ActiveRootWatch {
                    listeners,
                    stop_tx: Some(stop_tx),
                },
            );
        }

        let inner = Arc::clone(&self.inner);
        let root_path = resolved.root_path.clone();
        tokio::spawn(async move {
            run_coalescer_loop(
                inner,
                root_handle,
                root_path,
                is_git,
                ignored_dirs,
                os_handle,
                raw_rx,
                stop_rx,
            )
            .await;
        });

        Ok(LocalWatchSubscription {
            root_path: resolved.root_path.clone(),
            listener_id,
            rx,
            inner: Arc::clone(&self.inner),
        })
    }
}

#[allow(clippy::too_many_arguments)]
async fn run_coalescer_loop(
    inner: Arc<WatcherInner>,
    root_handle: String,
    root_path: PathBuf,
    is_git: bool,
    ignored_dirs: HashSet<String>,
    os_handle: OsWatcherHandle,
    mut raw_rx: mpsc::UnboundedReceiver<RawFsEvent>,
    mut stop_rx: oneshot::Receiver<()>,
) {
    let _keep_alive = os_handle;
    let mut seq = 0u64;
    let mut pending_dirs: BTreeSet<String> = BTreeSet::new();
    let mut pending_files: BTreeMap<String, FilesWatchEventKind> = BTreeMap::new();
    let mut pending_git_meta = false;
    let mut pending_head_changed = false;
    let mut pending_overflow = false;
    let mut flush_deadline: Option<tokio::time::Instant> = None;

    loop {
        let has_pending = flush_deadline.is_some();
        tokio::select! {
            biased;
            _ = &mut stop_rx => break,
            _ = async {
                if let Some(deadline) = flush_deadline {
                    tokio::time::sleep_until(deadline).await;
                } else {
                    std::future::pending::<()>().await;
                }
            }, if has_pending => {
                flush_deadline = None;
                let dirs: Vec<String> = pending_dirs.iter().cloned().collect();
                let files: Vec<FilesWatchFileChange> = pending_files
                    .iter()
                    .map(|(path, kind)| FilesWatchFileChange {
                        path: path.clone(),
                        kind: *kind as i32,
                    })
                    .collect();
                let git_meta_changed = pending_git_meta;
                let head_changed = pending_head_changed;
                let overflow = pending_overflow;

                pending_dirs.clear();
                pending_files.clear();
                pending_git_meta = false;
                pending_head_changed = false;
                pending_overflow = false;

                if dirs.is_empty() && files.is_empty() && !git_meta_changed && !overflow {
                    continue;
                }

                let branch = if head_changed && is_git {
                    Some(read_current_branch(&root_path).await)
                } else {
                    None
                };

                // Re-check stop after async git branch read.
                if stop_rx.try_recv().is_ok() {
                    break;
                }

                seq += 1;
                let changes_changed = !files.is_empty() || git_meta_changed || overflow;
                let notification = WatchNotification {
                    root_handle: root_handle.clone(),
                    root_path: root_path.clone(),
                    seq,
                    dirs,
                    files,
                    git_meta_changed,
                    changes_changed,
                    branch,
                    overflow,
                };
                emit_notification(&inner, &root_path, &notification);
            }
            maybe_raw = raw_rx.recv() => {
                let Some(raw) = maybe_raw else { break };
                let dirty = ingest_raw_event(
                    &root_path,
                    &ignored_dirs,
                    &raw,
                    &mut pending_dirs,
                    &mut pending_files,
                    &mut pending_git_meta,
                    &mut pending_head_changed,
                    &mut pending_overflow,
                );
                if dirty && flush_deadline.is_none() {
                    flush_deadline =
                        Some(tokio::time::Instant::now() + Duration::from_millis(FILES_WATCH_COALESCE_MS));
                }
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn ingest_raw_event(
    root_path: &Path,
    ignored_dirs: &HashSet<String>,
    raw: &RawFsEvent,
    pending_dirs: &mut BTreeSet<String>,
    pending_files: &mut BTreeMap<String, FilesWatchEventKind>,
    pending_git_meta: &mut bool,
    pending_head_changed: &mut bool,
    pending_overflow: &mut bool,
) -> bool {
    if raw.overflow {
        *pending_overflow = true;
        return true;
    }
    let Some(rel_path) = to_posix_relative(root_path, &raw.path) else {
        return false;
    };
    if rel_path == ".git" || rel_path.starts_with(".git/") {
        match classify_git_path(&rel_path) {
            GitPathClass::Head => {
                *pending_git_meta = true;
                *pending_head_changed = true;
                return true;
            }
            GitPathClass::Meta => {
                *pending_git_meta = true;
                return true;
            }
            GitPathClass::Ignore => return false,
        }
    }
    if is_inside_ignored_dir(&rel_path, ignored_dirs) {
        return false;
    }

    let parent = parent_relative_dir(&rel_path).to_owned();
    if !pending_dirs.contains(&parent) {
        if pending_dirs.len() < FILES_WATCH_MAX_DIRS_PER_EVENT {
            pending_dirs.insert(parent);
        } else {
            *pending_overflow = true;
        }
    }

    if let Some(existing) = pending_files.get(&rel_path).copied() {
        pending_files.insert(rel_path, merge_event_kind(Some(existing), raw.kind));
    } else if pending_files.len() < FILES_WATCH_MAX_FILES_PER_EVENT {
        pending_files.insert(rel_path, raw.kind);
    } else {
        *pending_overflow = true;
    }
    true
}

fn emit_notification(inner: &WatcherInner, root_path: &Path, notification: &WatchNotification) {
    let senders: Vec<mpsc::UnboundedSender<WatchNotification>> = {
        let roots = inner.roots.lock().expect("watcher roots lock");
        roots
            .get(root_path)
            .map(|e| e.listeners.values().cloned().collect())
            .unwrap_or_default()
    };
    for tx in senders {
        let _ = tx.send(notification.clone());
    }
    let passive: Vec<PassiveListener> = inner
        .passive_listeners
        .lock()
        .expect("passive listeners lock")
        .values()
        .cloned()
        .collect();
    for cb in passive {
        cb(notification);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_git_paths_and_merges_event_kinds() {
        assert_eq!(classify_git_path(".git/HEAD"), GitPathClass::Head);
        assert_eq!(classify_git_path(".git/index"), GitPathClass::Meta);
        assert_eq!(
            classify_git_path(".git/refs/heads/main"),
            GitPathClass::Meta
        );
        assert_eq!(
            classify_git_path(".git/objects/ab/1234"),
            GitPathClass::Ignore
        );
        assert_eq!(classify_git_path(".git/logs/HEAD"), GitPathClass::Ignore);
        assert_eq!(classify_git_path(".git/index.lock"), GitPathClass::Ignore);

        assert_eq!(
            merge_event_kind(
                Some(FilesWatchEventKind::Create),
                FilesWatchEventKind::Update
            ),
            FilesWatchEventKind::Create
        );
        assert_eq!(
            merge_event_kind(
                Some(FilesWatchEventKind::Delete),
                FilesWatchEventKind::Create
            ),
            FilesWatchEventKind::Update
        );
        assert_eq!(
            merge_event_kind(
                Some(FilesWatchEventKind::Create),
                FilesWatchEventKind::Delete
            ),
            FilesWatchEventKind::Delete
        );
        assert_eq!(parent_relative_dir("README.md"), "");
        assert_eq!(parent_relative_dir("apps/web/src/index.ts"), "apps/web/src");
    }

    #[tokio::test]
    async fn watcher_ref_counts_and_stops_when_last_client_drops() {
        let dir = PathBuf::from("/tmp").join(format!("sigo-watch-ut-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let real_dir = std::fs::canonicalize(&dir).unwrap();
        let resolved = ResolvedLocalRoot {
            root_path: real_dir.clone(),
            name: "ut".to_owned(),
            kind: FilesRootKind::Directory,
            branch: None,
        };

        let watcher = LocalFilesWatcher::new();
        assert_eq!(watcher.active_root_count(), 0);
        let (_tx, mut cancel) = watch::channel(false);

        let mut sub1 = watcher
            .watch("h1".to_owned(), &resolved, &mut cancel)
            .await
            .unwrap();
        let mut sub2 = watcher
            .watch("h1".to_owned(), &resolved, &mut cancel)
            .await
            .unwrap();
        assert_eq!(watcher.active_root_count(), 1);
        assert_eq!(watcher.listener_count(&real_dir), 2);

        tokio::time::sleep(Duration::from_millis(150)).await;
        std::fs::write(real_dir.join("hello.txt"), "world\n").unwrap();

        let ev1 = tokio::time::timeout(Duration::from_secs(5), sub1.recv())
            .await
            .expect("sub1 event")
            .expect("sub1 open");
        let ev2 = tokio::time::timeout(Duration::from_secs(5), sub2.recv())
            .await
            .expect("sub2 event")
            .expect("sub2 open");
        assert!(ev1.files.iter().any(|f| f.path == "hello.txt"));
        assert!(ev2.files.iter().any(|f| f.path == "hello.txt"));

        drop(sub1);
        assert_eq!(watcher.listener_count(&real_dir), 1);
        assert_eq!(watcher.active_root_count(), 1);

        drop(sub2);
        assert_eq!(watcher.listener_count(&real_dir), 0);
        assert_eq!(watcher.active_root_count(), 0);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
