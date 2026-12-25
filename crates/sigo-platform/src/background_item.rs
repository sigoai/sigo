//! Whether macOS lets a LaunchAgent run in the background (System Settings > General > Login
//! Items), read from `SMAppService` through a lazily loaded ServiceManagement framework.

use std::ffi::{CStr, c_char, c_void};
use std::path::Path;
use std::ptr;

use crate::apple::{AppleError, CFIndex, CFTypeRef, CoreFoundation, Library};

const SERVICE_MANAGEMENT: &CStr =
    c"/System/Library/Frameworks/ServiceManagement.framework/ServiceManagement";
const OBJC_RUNTIME: &CStr = c"/usr/lib/libobjc.A.dylib";

const K_CF_URL_POSIX_PATH_STYLE: CFIndex = 0;
/// `SMAppServiceStatusRequiresApproval`: the person turned the background item off.
const REQUIRES_APPROVAL: isize = 2;

/// Reports whether the person turned off the background item of the LaunchAgent `definition`.
/// `false` when macOS does not know the item, and before macOS 13, which has no such setting.
pub(crate) fn is_disallowed(definition: &Path) -> bool {
    matches!(legacy_status(definition), Ok(Some(REQUIRES_APPROVAL)))
}

/// `[SMAppService statusForLegacyURL:]`. `None` when this macOS has no `SMAppService`.
fn legacy_status(definition: &Path) -> Result<Option<isize>, AppleError> {
    let core = CoreFoundation::load()?;
    let runtime = Library::open(OBJC_RUNTIME)?;
    // Loading the framework registers the class with the Objective-C runtime.
    Library::open(SERVICE_MANAGEMENT)?;
    // SAFETY: the type matches the signature in CFURL.h.
    let url_create: unsafe extern "C" fn(CFTypeRef, CFTypeRef, CFIndex, u8) -> CFTypeRef =
        unsafe { core.library.function(c"CFURLCreateWithFileSystemPath")? };
    // SAFETY: the type matches the signature in objc/runtime.h.
    let get_class: unsafe extern "C" fn(*const c_char) -> *mut c_void =
        unsafe { runtime.function(c"objc_getClass")? };
    // SAFETY: the type matches the signature in objc/runtime.h.
    let register_selector: unsafe extern "C" fn(*const c_char) -> *const c_void =
        unsafe { runtime.function(c"sel_registerName")? };
    // SAFETY: `objc_msgSend` is called with the C type of the method it reaches, which is
    // `+ (SMAppServiceStatus)statusForLegacyURL:(NSURL *)url` with an `NSInteger` result.
    let send: unsafe extern "C" fn(*mut c_void, *const c_void, CFTypeRef) -> isize =
        unsafe { runtime.function(c"objc_msgSend")? };
    // SAFETY: the type matches the runtime's documented ABI.
    let pool_push: unsafe extern "C" fn() -> *mut c_void =
        unsafe { runtime.function(c"objc_autoreleasePoolPush")? };
    // SAFETY: the type matches the runtime's documented ABI.
    let pool_pop: unsafe extern "C" fn(*mut c_void) =
        unsafe { runtime.function(c"objc_autoreleasePoolPop")? };

    // SAFETY: the name is NUL-terminated.
    let class = unsafe { get_class(c"SMAppService".as_ptr()) };
    if class.is_null() {
        return Ok(None);
    }
    let path = core.string(&definition.to_string_lossy())?;
    // SAFETY: `path` is a live CFString; a null allocator selects the default one.
    let url = unsafe { url_create(ptr::null(), path.as_ptr(), K_CF_URL_POSIX_PATH_STYLE, 0) };
    // SAFETY: a `Create` result is owned by this function and released only by the `CfObject`.
    let url = unsafe { core.own(url, c"CFURL")? };
    // SAFETY: the name is NUL-terminated.
    let selector = unsafe { register_selector(c"statusForLegacyURL:".as_ptr()) };
    // SAFETY: the pool is popped below, on the same thread and in order.
    let pool = unsafe { pool_push() };
    // SAFETY: `SMAppService` implements this class method since its introduction, and a CFURL is
    // toll-free bridged to `NSURL`.
    let status = unsafe { send(class, selector, url.as_ptr()) };
    // SAFETY: `pool` came from the matching push.
    unsafe { pool_pop(pool) };
    Ok(Some(status))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_agent_that_macos_does_not_know_is_not_disallowed() {
        let definition = Path::new("/nonexistent/sh.sigo.test.plist");
        // `Ok` proves that every symbol and the class method resolved.
        let status = legacy_status(definition).unwrap();
        assert!(status.is_none_or(|status| status != REQUIRES_APPROVAL));
        assert!(!is_disallowed(definition));
    }
}
