//! Keychain Services through a lazily loaded Security framework.

use std::ffi::{CStr, c_void};
use std::ptr;
use std::sync::OnceLock;

use super::{KeychainError, SecretString};
use crate::apple::{AppleError, CFIndex, CFTypeRef, CfObject, CoreFoundation, Library};

type OSStatus = i32;

const SECURITY: &CStr = c"/System/Library/Frameworks/Security.framework/Security";

const ERR_SEC_SUCCESS: OSStatus = 0;
const ERR_SEC_USER_CANCELED: OSStatus = -128;
const ERR_SEC_NOT_AVAILABLE: OSStatus = -25291;
const ERR_SEC_AUTH_FAILED: OSStatus = -25293;
const ERR_SEC_DUPLICATE_ITEM: OSStatus = -25299;
const ERR_SEC_ITEM_NOT_FOUND: OSStatus = -25300;
const ERR_SEC_INTERACTION_NOT_ALLOWED: OSStatus = -25308;

struct Symbols {
    core: &'static CoreFoundation,
    data_create: unsafe extern "C" fn(CFTypeRef, *const u8, CFIndex) -> CFTypeRef,
    data_get_length: unsafe extern "C" fn(CFTypeRef) -> CFIndex,
    data_get_byte_ptr: unsafe extern "C" fn(CFTypeRef) -> *const u8,
    dictionary_create: unsafe extern "C" fn(
        CFTypeRef,
        *const CFTypeRef,
        *const CFTypeRef,
        CFIndex,
        *const c_void,
        *const c_void,
    ) -> CFTypeRef,
    dictionary_key_callbacks: *const c_void,
    dictionary_value_callbacks: *const c_void,
    boolean_true: CFTypeRef,

    item_copy_matching: unsafe extern "C" fn(CFTypeRef, *mut CFTypeRef) -> OSStatus,
    item_add: unsafe extern "C" fn(CFTypeRef, *mut CFTypeRef) -> OSStatus,
    item_update: unsafe extern "C" fn(CFTypeRef, CFTypeRef) -> OSStatus,
    item_delete: unsafe extern "C" fn(CFTypeRef) -> OSStatus,

    class: CFTypeRef,
    class_generic_password: CFTypeRef,
    attr_service: CFTypeRef,
    attr_account: CFTypeRef,
    value_data: CFTypeRef,
    return_data: CFTypeRef,
    match_limit: CFTypeRef,
    match_limit_one: CFTypeRef,
}

// SAFETY: every field is an immutable process-global function pointer or framework constant.
unsafe impl Send for Symbols {}
// SAFETY: see `Send`.
unsafe impl Sync for Symbols {}

impl From<AppleError> for KeychainError {
    fn from(error: AppleError) -> Self {
        Self::Other(error.to_string())
    }
}

impl Symbols {
    fn load() -> Result<&'static Self, KeychainError> {
        static LOADED: OnceLock<Result<Symbols, AppleError>> = OnceLock::new();
        LOADED
            .get_or_init(Self::resolve)
            .as_ref()
            .map_err(|error| (*error).into())
    }

    fn resolve() -> Result<Self, AppleError> {
        let core = CoreFoundation::load()?;
        let cf = &core.library;
        let security = Library::open(SECURITY)?;
        Ok(Self {
            core,
            // SAFETY: the field type matches the C signature of `CFDataCreate`.
            data_create: unsafe { cf.function(c"CFDataCreate") }?,
            // SAFETY: the field type matches the C signature of `CFDataGetLength`.
            data_get_length: unsafe { cf.function(c"CFDataGetLength") }?,
            // SAFETY: the field type matches the C signature of `CFDataGetBytePtr`.
            data_get_byte_ptr: unsafe { cf.function(c"CFDataGetBytePtr") }?,
            // SAFETY: the field type matches the C signature of `CFDictionaryCreate`.
            dictionary_create: unsafe { cf.function(c"CFDictionaryCreate") }?,
            dictionary_key_callbacks: cf.address(c"kCFTypeDictionaryKeyCallBacks")?,
            dictionary_value_callbacks: cf.address(c"kCFTypeDictionaryValueCallBacks")?,
            // SAFETY: `kCFBooleanTrue` is a CFStringRef or CFBooleanRef constant.
            boolean_true: unsafe { cf.constant(c"kCFBooleanTrue") }?,
            // SAFETY: the field type matches the C signature of `SecItemCopyMatching`.
            item_copy_matching: unsafe { security.function(c"SecItemCopyMatching") }?,
            // SAFETY: the field type matches the C signature of `SecItemAdd`.
            item_add: unsafe { security.function(c"SecItemAdd") }?,
            // SAFETY: the field type matches the C signature of `SecItemUpdate`.
            item_update: unsafe { security.function(c"SecItemUpdate") }?,
            // SAFETY: the field type matches the C signature of `SecItemDelete`.
            item_delete: unsafe { security.function(c"SecItemDelete") }?,
            // SAFETY: `kSecClass` is a CFStringRef or CFBooleanRef constant.
            class: unsafe { security.constant(c"kSecClass") }?,
            // SAFETY: `kSecClassGenericPassword` is a CFStringRef or CFBooleanRef constant.
            class_generic_password: unsafe { security.constant(c"kSecClassGenericPassword") }?,
            // SAFETY: `kSecAttrService` is a CFStringRef or CFBooleanRef constant.
            attr_service: unsafe { security.constant(c"kSecAttrService") }?,
            // SAFETY: `kSecAttrAccount` is a CFStringRef or CFBooleanRef constant.
            attr_account: unsafe { security.constant(c"kSecAttrAccount") }?,
            // SAFETY: `kSecValueData` is a CFStringRef or CFBooleanRef constant.
            value_data: unsafe { security.constant(c"kSecValueData") }?,
            // SAFETY: `kSecReturnData` is a CFStringRef or CFBooleanRef constant.
            return_data: unsafe { security.constant(c"kSecReturnData") }?,
            // SAFETY: `kSecMatchLimit` is a CFStringRef or CFBooleanRef constant.
            match_limit: unsafe { security.constant(c"kSecMatchLimit") }?,
            // SAFETY: `kSecMatchLimitOne` is a CFStringRef or CFBooleanRef constant.
            match_limit_one: unsafe { security.constant(c"kSecMatchLimitOne") }?,
        })
    }

    fn data(&self, bytes: &[u8]) -> Result<CfObject, AppleError> {
        // SAFETY: `bytes` is readable for the length passed and is copied.
        let data =
            unsafe { (self.data_create)(ptr::null(), bytes.as_ptr(), bytes.len().cast_signed()) };
        // SAFETY: a `Create` result is owned by this function and released only by the `CfObject`.
        unsafe { self.core.own(data, c"CFData") }
    }

    /// Builds a dictionary that retains the live CoreFoundation objects in `entries`.
    fn dictionary<const N: usize>(
        &self,
        entries: [(CFTypeRef, CFTypeRef); N],
    ) -> Result<CfObject, AppleError> {
        let keys = entries.map(|(key, _)| key);
        let values = entries.map(|(_, value)| value);
        // SAFETY: both arrays hold `N` live objects, and the callbacks retain them.
        let dictionary = unsafe {
            (self.dictionary_create)(
                ptr::null(),
                keys.as_ptr(),
                values.as_ptr(),
                N.cast_signed(),
                self.dictionary_key_callbacks,
                self.dictionary_value_callbacks,
            )
        };
        // SAFETY: a `Create` result is owned by this function and released only by the `CfObject`.
        unsafe { self.core.own(dictionary, c"CFDictionary") }
    }
}

fn map_status(status: OSStatus) -> KeychainError {
    match status {
        ERR_SEC_USER_CANCELED | ERR_SEC_AUTH_FAILED | ERR_SEC_INTERACTION_NOT_ALLOWED => {
            KeychainError::AccessDenied(format!("macOS Keychain OSStatus {status}"))
        }
        ERR_SEC_NOT_AVAILABLE => {
            KeychainError::Unavailable(format!("macOS Keychain unavailable ({status})"))
        }
        other => KeychainError::Other(format!("macOS Keychain OSStatus {other}")),
    }
}

pub(super) fn get(service: &str, name: &str) -> Result<Option<SecretString>, KeychainError> {
    let symbols = Symbols::load()?;
    let service = symbols.core.string(service)?;
    let account = symbols.core.string(name)?;
    let query = symbols.dictionary([
        (symbols.class, symbols.class_generic_password),
        (symbols.attr_service, service.as_ptr()),
        (symbols.attr_account, account.as_ptr()),
        (symbols.return_data, symbols.boolean_true),
        (symbols.match_limit, symbols.match_limit_one),
    ])?;

    let mut result: CFTypeRef = ptr::null();
    // SAFETY: `query` is a live dictionary and `result` is writable.
    let status = unsafe { (symbols.item_copy_matching)(query.as_ptr(), &raw mut result) };
    match status {
        ERR_SEC_SUCCESS => {}
        ERR_SEC_ITEM_NOT_FOUND => return Ok(None),
        other => return Err(map_status(other)),
    }
    // SAFETY: on success `result` is an object that this function owns.
    let data = unsafe { symbols.core.own(result, c"CFData")? };
    // SAFETY: `kSecReturnData` with a limit of one makes the result a CFData.
    let length = unsafe { (symbols.data_get_length)(data.as_ptr()) };
    let length = usize::try_from(length)
        .map_err(|_| KeychainError::Other("invalid CFData length".to_owned()))?;
    let bytes = if length == 0 {
        &[]
    } else {
        // SAFETY: `data` is a live CFData.
        let start = unsafe { (symbols.data_get_byte_ptr)(data.as_ptr()) };
        if start.is_null() {
            return Err(KeychainError::Other("null CFData byte pointer".to_owned()));
        }
        // SAFETY: `start` addresses `length` initialized bytes that live as long as `data`.
        unsafe { std::slice::from_raw_parts(start, length) }
    };
    std::str::from_utf8(bytes)
        .map(|value| Some(SecretString::new(value.to_owned())))
        .map_err(|_| KeychainError::Other("keychain item is not valid UTF-8".to_owned()))
}

pub(super) fn set(service: &str, name: &str, value: &str) -> Result<(), KeychainError> {
    let symbols = Symbols::load()?;
    let service = symbols.core.string(service)?;
    let account = symbols.core.string(name)?;
    let data = symbols.data(value.as_bytes())?;

    let item = symbols.dictionary([
        (symbols.class, symbols.class_generic_password),
        (symbols.attr_service, service.as_ptr()),
        (symbols.attr_account, account.as_ptr()),
        (symbols.value_data, data.as_ptr()),
    ])?;
    // SAFETY: `item` is a live dictionary; a null result pointer requests no reference.
    match unsafe { (symbols.item_add)(item.as_ptr(), ptr::null_mut()) } {
        ERR_SEC_SUCCESS => return Ok(()),
        ERR_SEC_DUPLICATE_ITEM => {}
        other => return Err(map_status(other)),
    }

    let query = symbols.dictionary([
        (symbols.class, symbols.class_generic_password),
        (symbols.attr_service, service.as_ptr()),
        (symbols.attr_account, account.as_ptr()),
    ])?;
    let update = symbols.dictionary([(symbols.value_data, data.as_ptr())])?;
    // SAFETY: both arguments are live dictionaries.
    match unsafe { (symbols.item_update)(query.as_ptr(), update.as_ptr()) } {
        ERR_SEC_SUCCESS => Ok(()),
        other => Err(map_status(other)),
    }
}

pub(super) fn delete(service: &str, name: &str) -> Result<bool, KeychainError> {
    let symbols = Symbols::load()?;
    let service = symbols.core.string(service)?;
    let account = symbols.core.string(name)?;
    let query = symbols.dictionary([
        (symbols.class, symbols.class_generic_password),
        (symbols.attr_service, service.as_ptr()),
        (symbols.attr_account, account.as_ptr()),
    ])?;
    // SAFETY: `query` is a live dictionary.
    match unsafe { (symbols.item_delete)(query.as_ptr()) } {
        ERR_SEC_SUCCESS => Ok(true),
        ERR_SEC_ITEM_NOT_FOUND => Ok(false),
        other => Err(map_status(other)),
    }
}
