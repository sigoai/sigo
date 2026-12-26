//! Apple frameworks loaded on first use, so the executable never links them (ADR-0079 section 2).

use std::ffi::{CStr, c_void};
use std::fmt;
#[cfg(any(feature = "fs-watch", feature = "keychain", feature = "service"))]
use std::ptr;
use std::sync::OnceLock;

pub(crate) type CFIndex = isize;
pub(crate) type CFTypeRef = *const c_void;

const CORE_FOUNDATION: &CStr =
    c"/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation";
pub(crate) const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;

/// A framework, symbol, or CoreFoundation object that could not be obtained.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct AppleError(&'static CStr);

impl fmt::Display for AppleError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "macOS could not provide {}", self.0.to_string_lossy())
    }
}

/// Handle of a library that stays loaded until the process exits.
pub(crate) struct Library(*mut c_void);

impl Library {
    /// The images that every process already has, including libdispatch.
    #[cfg(feature = "fs-watch")]
    pub(crate) const LOADED: Self = Self(libc::RTLD_DEFAULT);

    pub(crate) fn open(path: &'static CStr) -> Result<Self, AppleError> {
        // SAFETY: `path` is NUL-terminated and names a system framework, whose initializers are
        // safe to run on any thread.
        let handle = unsafe { libc::dlopen(path.as_ptr(), libc::RTLD_LAZY) };
        if handle.is_null() {
            return Err(AppleError(path));
        }
        Ok(Self(handle))
    }

    pub(crate) fn address(&self, name: &'static CStr) -> Result<*mut c_void, AppleError> {
        // SAFETY: the handle is never closed, and `name` is NUL-terminated.
        let address = unsafe { libc::dlsym(self.0, name.as_ptr()) };
        if address.is_null() {
            return Err(AppleError(name));
        }
        Ok(address)
    }

    /// Resolves a C function.
    ///
    /// # Safety
    ///
    /// `F` must be the `unsafe extern "C" fn` type that matches the documented signature of `name`.
    pub(crate) unsafe fn function<F: Copy>(&self, name: &'static CStr) -> Result<F, AppleError> {
        const { assert!(size_of::<F>() == size_of::<*mut c_void>()) };
        let address = self.address(name)?;
        // SAFETY: the sizes match, and the caller guarantees that `F` is the function's type.
        Ok(unsafe { std::mem::transmute_copy(&address) })
    }

    /// Reads an object constant such as `kSecClass`.
    ///
    /// # Safety
    ///
    /// `name` must be a constant whose C type is a CoreFoundation reference.
    #[cfg(feature = "keychain")]
    pub(crate) unsafe fn constant(&self, name: &'static CStr) -> Result<CFTypeRef, AppleError> {
        let slot = self.address(name)?.cast_const().cast::<CFTypeRef>();
        // SAFETY: the caller guarantees that the symbol is an initialized, immutable reference.
        let value = unsafe { *slot };
        if value.is_null() {
            return Err(AppleError(name));
        }
        Ok(value)
    }
}

/// The CoreFoundation functions that more than one module needs.
pub(crate) struct CoreFoundation {
    pub(crate) library: Library,
    #[cfg(any(feature = "fs-watch", feature = "keychain", feature = "service"))]
    string_create: unsafe extern "C" fn(CFTypeRef, *const u8, CFIndex, u32, u8) -> CFTypeRef,
    release: unsafe extern "C" fn(CFTypeRef),
}

// SAFETY: the fields are a library handle that is never closed and immutable function pointers.
unsafe impl Send for CoreFoundation {}
// SAFETY: see `Send`.
unsafe impl Sync for CoreFoundation {}

impl CoreFoundation {
    pub(crate) fn load() -> Result<&'static Self, AppleError> {
        static LOADED: OnceLock<Result<CoreFoundation, AppleError>> = OnceLock::new();
        LOADED
            .get_or_init(|| {
                let library = Library::open(CORE_FOUNDATION)?;
                // SAFETY: the field type matches the signature in CFString.h.
                #[cfg(any(feature = "fs-watch", feature = "keychain", feature = "service"))]
                let string_create = unsafe { library.function(c"CFStringCreateWithBytes")? };
                // SAFETY: the field type matches the signature in CFBase.h.
                let release = unsafe { library.function(c"CFRelease")? };
                Ok(Self {
                    library,
                    #[cfg(any(feature = "fs-watch", feature = "keychain", feature = "service"))]
                    string_create,
                    release,
                })
            })
            .as_ref()
            .map_err(|error| *error)
    }

    /// Takes ownership of the result of a CoreFoundation `Create` or `Copy` function.
    ///
    /// # Safety
    ///
    /// `object` must be null or a reference that the caller owns and does not release itself.
    pub(crate) unsafe fn own(
        &self,
        object: CFTypeRef,
        name: &'static CStr,
    ) -> Result<CfObject, AppleError> {
        if object.is_null() {
            return Err(AppleError(name));
        }
        Ok(CfObject {
            object,
            release: self.release,
        })
    }

    #[cfg(any(feature = "fs-watch", feature = "keychain", feature = "service"))]
    pub(crate) fn string(&self, value: &str) -> Result<CfObject, AppleError> {
        // SAFETY: `value` is UTF-8 of the length passed and is copied; a null allocator selects the
        // default one.
        let string = unsafe {
            (self.string_create)(
                ptr::null(),
                value.as_ptr(),
                value.len().cast_signed(),
                K_CF_STRING_ENCODING_UTF8,
                0,
            )
        };
        // SAFETY: a `Create` result is owned by this function and released only by the `CfObject`.
        unsafe { self.own(string, c"CFString") }
    }
}

/// Owned CoreFoundation reference, released on drop.
pub(crate) struct CfObject {
    object: CFTypeRef,
    release: unsafe extern "C" fn(CFTypeRef),
}

impl CfObject {
    pub(crate) fn as_ptr(&self) -> CFTypeRef {
        self.object
    }
}

impl Drop for CfObject {
    fn drop(&mut self) {
        // SAFETY: `object` is non-null and this value owns one reference to it.
        unsafe { (self.release)(self.object) };
    }
}
