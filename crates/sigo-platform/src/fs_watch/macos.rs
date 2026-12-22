//! FSEvents through a lazily loaded CoreServices framework.

use std::ffi::{CStr, OsStr, c_char, c_void};
use std::io;
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::ptr;
use std::sync::{Arc, OnceLock};

use super::{Exclusions, FsChange, FsEvent, FsEventSink, WatchScope};
use crate::apple::{AppleError, CFIndex, CFTypeRef, CfObject, CoreFoundation, Library};

type StreamRef = *mut c_void;
type DispatchQueue = *mut c_void;

const CORE_SERVICES: &CStr = c"/System/Library/Frameworks/CoreServices.framework/CoreServices";
const QUEUE_LABEL: &CStr = c"sh.sigo.files.watch";

const EVENT_ID_SINCE_NOW: u64 = u64::MAX;
const CREATE_FLAG_NO_DEFER: u32 = 0x0000_0002;
const CREATE_FLAG_FILE_EVENTS: u32 = 0x0000_0010;
const LATENCY_SECONDS: f64 = 0.025;
/// `FSEventStreamSetExclusionPaths` rejects longer lists.
const MAX_KERNEL_EXCLUSIONS: usize = 8;

const FLAG_MUST_SCAN_SUB_DIRS: u32 = 0x0000_0001;
const FLAG_USER_DROPPED: u32 = 0x0000_0002;
const FLAG_KERNEL_DROPPED: u32 = 0x0000_0004;
const FLAG_ITEM_CREATED: u32 = 0x0000_0100;
const FLAG_ITEM_MODIFIED: u32 = 0x0000_1000;

type StreamCallback = unsafe extern "C" fn(
    stream: StreamRef,
    info: *mut c_void,
    event_count: usize,
    event_paths: *mut c_void,
    event_flags: *const u32,
    event_ids: *const u64,
);

#[repr(C)]
struct StreamContext {
    version: CFIndex,
    info: *mut c_void,
    retain: Option<unsafe extern "C" fn(*const c_void) -> *const c_void>,
    release: Option<unsafe extern "C" fn(*const c_void)>,
    copy_description: Option<unsafe extern "C" fn(*const c_void) -> CFTypeRef>,
}

struct Symbols {
    core: &'static CoreFoundation,
    array_create:
        unsafe extern "C" fn(CFTypeRef, *const CFTypeRef, CFIndex, *const c_void) -> CFTypeRef,
    array_callbacks: *const c_void,
    stream_create: unsafe extern "C" fn(
        CFTypeRef,
        StreamCallback,
        *const StreamContext,
        CFTypeRef,
        u64,
        f64,
        u32,
    ) -> StreamRef,
    stream_set_exclusion_paths: unsafe extern "C" fn(StreamRef, CFTypeRef) -> u8,
    stream_set_dispatch_queue: unsafe extern "C" fn(StreamRef, DispatchQueue),
    stream_start: unsafe extern "C" fn(StreamRef) -> u8,
    stream_stop: unsafe extern "C" fn(StreamRef),
    stream_invalidate: unsafe extern "C" fn(StreamRef),
    stream_release: unsafe extern "C" fn(StreamRef),
    queue_create: unsafe extern "C" fn(*const c_char, *const c_void) -> DispatchQueue,
    queue_release: unsafe extern "C" fn(DispatchQueue),
}

// SAFETY: every field is an immutable process-global function pointer or framework constant.
unsafe impl Send for Symbols {}
// SAFETY: see `Send`.
unsafe impl Sync for Symbols {}

impl From<AppleError> for io::Error {
    fn from(error: AppleError) -> Self {
        Self::new(io::ErrorKind::Unsupported, error.to_string())
    }
}

impl Symbols {
    fn load() -> Result<&'static Self, AppleError> {
        static LOADED: OnceLock<Result<Symbols, AppleError>> = OnceLock::new();
        LOADED
            .get_or_init(Self::resolve)
            .as_ref()
            .map_err(|error| *error)
    }

    fn resolve() -> Result<Self, AppleError> {
        let core = CoreFoundation::load()?;
        let services = Library::open(CORE_SERVICES)?;
        Ok(Self {
            core,
            // SAFETY: the field type matches the C signature of `CFArrayCreate`.
            array_create: unsafe { core.library.function(c"CFArrayCreate") }?,
            array_callbacks: core.library.address(c"kCFTypeArrayCallBacks")?,
            // SAFETY: the field type matches the C signature of `FSEventStreamCreate`.
            stream_create: unsafe { services.function(c"FSEventStreamCreate") }?,
            // SAFETY: the field type matches the C signature of `FSEventStreamSetExclusionPaths`.
            stream_set_exclusion_paths: unsafe {
                services.function(c"FSEventStreamSetExclusionPaths")
            }?,
            // SAFETY: the field type matches the C signature of `FSEventStreamSetDispatchQueue`.
            stream_set_dispatch_queue: unsafe {
                services.function(c"FSEventStreamSetDispatchQueue")
            }?,
            // SAFETY: the field type matches the C signature of `FSEventStreamStart`.
            stream_start: unsafe { services.function(c"FSEventStreamStart") }?,
            // SAFETY: the field type matches the C signature of `FSEventStreamStop`.
            stream_stop: unsafe { services.function(c"FSEventStreamStop") }?,
            // SAFETY: the field type matches the C signature of `FSEventStreamInvalidate`.
            stream_invalidate: unsafe { services.function(c"FSEventStreamInvalidate") }?,
            // SAFETY: the field type matches the C signature of `FSEventStreamRelease`.
            stream_release: unsafe { services.function(c"FSEventStreamRelease") }?,
            // SAFETY: the field type matches the C signature of `dispatch_queue_create`.
            queue_create: unsafe { Library::LOADED.function(c"dispatch_queue_create") }?,
            // SAFETY: the field type matches the C signature of `dispatch_release`.
            queue_release: unsafe { Library::LOADED.function(c"dispatch_release") }?,
        })
    }

    fn path_array<'a>(
        &self,
        paths: impl Iterator<Item = &'a Path>,
    ) -> Result<CfObject, AppleError> {
        let strings = paths
            .map(|path| self.core.string(&path.to_string_lossy()))
            .collect::<Result<Vec<_>, _>>()?;
        let references: Vec<CFTypeRef> = strings.iter().map(CfObject::as_ptr).collect();
        // SAFETY: `references` holds live strings, which the callbacks retain.
        let array = unsafe {
            (self.array_create)(
                ptr::null(),
                references.as_ptr(),
                references.len().cast_signed(),
                self.array_callbacks,
            )
        };
        // SAFETY: a `Create` result is owned by this function and released only by the `CfObject`.
        unsafe { self.core.own(array, c"CFArray") }
    }
}

struct CallbackContext {
    exclusions: Exclusions,
    sink: FsEventSink,
}

unsafe extern "C" fn release_context(info: *const c_void) {
    // SAFETY: `info` came from `Arc::into_raw`, and the stream releases it exactly once.
    drop(unsafe { Arc::from_raw(info.cast::<CallbackContext>()) });
}

unsafe extern "C" fn on_events(
    _stream: StreamRef,
    info: *mut c_void,
    event_count: usize,
    event_paths: *mut c_void,
    event_flags: *const u32,
    _event_ids: *const u64,
) {
    if event_count == 0 || info.is_null() || event_paths.is_null() || event_flags.is_null() {
        return;
    }
    // SAFETY: the stream keeps its context alive until `release_context`.
    let context = unsafe { &*info.cast::<CallbackContext>() };
    // SAFETY: without `UseCFTypes` the paths are an array of `event_count` C strings.
    let paths =
        unsafe { std::slice::from_raw_parts(event_paths.cast::<*const c_char>(), event_count) };
    // SAFETY: there is one flag word for each event.
    let flags = unsafe { std::slice::from_raw_parts(event_flags, event_count) };

    for (&path, &flags) in paths.iter().zip(flags) {
        if flags & (FLAG_MUST_SCAN_SUB_DIRS | FLAG_USER_DROPPED | FLAG_KERNEL_DROPPED) != 0 {
            (context.sink)(FsEvent::Overflow);
            continue;
        }
        if path.is_null() {
            continue;
        }
        // SAFETY: the path is a NUL-terminated string that is valid during the callback.
        let path = unsafe { CStr::from_ptr(path) };
        let path = PathBuf::from(OsStr::from_bytes(path.to_bytes()));
        // Filtering here keeps churn in a large ignored tree out of the event queue.
        if context.exclusions.contains(&path) {
            continue;
        }
        let change = classify(&path, flags);
        (context.sink)(FsEvent::Changed { path, change });
    }
}

/// One event may combine several changes, so the current state of the path decides.
fn classify(path: &Path, flags: u32) -> FsChange {
    if path.symlink_metadata().is_err() {
        return FsChange::Delete;
    }
    let has = |flag| flags & flag != 0;
    if has(FLAG_ITEM_CREATED) && !has(FLAG_ITEM_MODIFIED) {
        FsChange::Create
    } else {
        FsChange::Update
    }
}

/// Event stream that is not running, or is being torn down.
struct Stream {
    symbols: &'static Symbols,
    stream: StreamRef,
}

impl Drop for Stream {
    fn drop(&mut self) {
        // SAFETY: this value owns the stream. Releasing it also releases the callback context.
        unsafe { (self.symbols.stream_release)(self.stream) };
    }
}

struct Queue {
    symbols: &'static Symbols,
    queue: DispatchQueue,
}

impl Drop for Queue {
    fn drop(&mut self) {
        // SAFETY: this value owns one reference to the queue.
        unsafe { (self.symbols.queue_release)(self.queue) };
    }
}

/// Running stream. Fields drop in order: the stream goes before its queue.
pub(super) struct Subscription {
    stream: Stream,
    _queue: Queue,
}

// SAFETY: FSEvents and libdispatch allow these calls from any thread, and the value is only
// dropped, never mutated.
unsafe impl Send for Subscription {}
// SAFETY: shared references expose no operation.
unsafe impl Sync for Subscription {}

impl Drop for Subscription {
    fn drop(&mut self) {
        let Stream { symbols, stream } = self.stream;
        // SAFETY: the stream was scheduled and started, so it can be stopped.
        unsafe { (symbols.stream_stop)(stream) };
        // SAFETY: the stopped stream is still scheduled; invalidation detaches it from the queue, and
        // the fields then release both.
        unsafe { (symbols.stream_invalidate)(stream) };
    }
}

pub(super) fn watch(scope: &WatchScope, sink: FsEventSink) -> io::Result<Subscription> {
    let symbols = Symbols::load()?;
    let stream = create_stream(symbols, scope, sink)?;

    if !scope.excluded.is_empty() {
        let excluded = scope.excluded.iter().take(MAX_KERNEL_EXCLUSIONS);
        let excluded = symbols.path_array(excluded.map(PathBuf::as_path))?;
        // The callback filters the same directories, so a refusal only costs efficiency.
        // SAFETY: the stream is not started yet, and `excluded` is an array of strings.
        unsafe { (symbols.stream_set_exclusion_paths)(stream.stream, excluded.as_ptr()) };
    }

    // SAFETY: the label is NUL-terminated, and null attributes create a serial queue.
    let queue = unsafe { (symbols.queue_create)(QUEUE_LABEL.as_ptr(), ptr::null()) };
    if queue.is_null() {
        return Err(io::Error::other("dispatch_queue_create failed"));
    }
    let queue = Queue { symbols, queue };
    // SAFETY: both objects are live.
    unsafe { (symbols.stream_set_dispatch_queue)(stream.stream, queue.queue) };
    // SAFETY: the stream has a queue.
    if unsafe { (symbols.stream_start)(stream.stream) } == 0 {
        // SAFETY: a scheduled stream must be invalidated before its release.
        unsafe { (symbols.stream_invalidate)(stream.stream) };
        return Err(io::Error::other("FSEventStreamStart failed"));
    }
    Ok(Subscription {
        stream,
        _queue: queue,
    })
}

fn create_stream(
    symbols: &'static Symbols,
    scope: &WatchScope,
    sink: FsEventSink,
) -> io::Result<Stream> {
    let roots = symbols.path_array(std::iter::once(scope.root.as_path()))?;
    let context = Arc::into_raw(Arc::new(CallbackContext {
        exclusions: Exclusions::new(scope),
        sink,
    }));
    let stream_context = StreamContext {
        version: 0,
        info: context.cast_mut().cast(),
        retain: None,
        release: Some(release_context),
        copy_description: None,
    };
    // SAFETY: the arguments are live for the call, which copies `stream_context` and retains
    // `roots`. On success the stream owns `context`.
    let stream = unsafe {
        (symbols.stream_create)(
            ptr::null(),
            on_events,
            &raw const stream_context,
            roots.as_ptr(),
            EVENT_ID_SINCE_NOW,
            LATENCY_SECONDS,
            CREATE_FLAG_FILE_EVENTS | CREATE_FLAG_NO_DEFER,
        )
    };
    if stream.is_null() {
        // SAFETY: no stream exists, so nothing else releases the context.
        drop(unsafe { Arc::from_raw(context) });
        return Err(io::Error::other("FSEventStreamCreate failed"));
    }
    Ok(Stream { symbols, stream })
}
