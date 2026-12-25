//! Identity of the current user and machine.

use std::ffi::{CStr, OsStr, OsString, c_char};
#[cfg(target_os = "macos")]
use std::fmt::Write as _;
use std::io;
use std::mem::MaybeUninit;
use std::os::unix::ffi::OsStrExt;
use std::path::PathBuf;
use std::ptr;

use sigo_types::secret::SecretString;

const INITIAL_RECORD_BYTES: usize = 1024;
const MAX_RECORD_BYTES: usize = 1024 * 1024;
/// Longer than the host name limit on every supported platform (macOS allows 255 bytes).
const HOSTNAME_BYTES: usize = 256;

/// One entry of the system account database.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UserRecord {
    pub name: OsString,
    pub home_dir: PathBuf,
    pub shell: PathBuf,
}

pub fn effective_user_id() -> u32 {
    // SAFETY: `geteuid` has no preconditions and always succeeds.
    unsafe { libc::geteuid() }
}

pub fn real_user_id() -> u32 {
    // SAFETY: `getuid` has no preconditions and always succeeds.
    unsafe { libc::getuid() }
}

/// Looks up the real user in the account database. `None` means that the user has no entry.
pub fn current_user() -> io::Result<Option<UserRecord>> {
    let uid = real_user_id();
    let mut buffer: Vec<c_char> = vec![0; INITIAL_RECORD_BYTES];
    loop {
        let mut record = MaybeUninit::<libc::passwd>::uninit();
        let mut found = ptr::null_mut();
        // SAFETY: `record`, `buffer`, and `found` are writable and outlive the call, and the
        // length passed is the length of `buffer`.
        let status = unsafe {
            libc::getpwuid_r(
                uid,
                record.as_mut_ptr(),
                buffer.as_mut_ptr(),
                buffer.len(),
                &raw mut found,
            )
        };
        match status {
            0 if found.is_null() => return Ok(None),
            0 => {
                // SAFETY: a zero status with a non-null `found` means that `record` is initialized.
                let record = unsafe { record.assume_init() };
                // The fields of an initialized record are null or NUL-terminated strings in
                // `buffer`, which is neither modified nor dropped before they are copied.
                // SAFETY: `pw_name` is null or a NUL-terminated string in `buffer` (see above).
                let name = unsafe { copy_c_string(record.pw_name) };
                // SAFETY: `pw_dir` is null or a NUL-terminated string in `buffer` (see above).
                let home_dir = unsafe { copy_c_string(record.pw_dir) };
                // SAFETY: `pw_shell` is null or a NUL-terminated string in `buffer` (see above).
                let shell = unsafe { copy_c_string(record.pw_shell) };
                return Ok(Some(UserRecord {
                    name,
                    home_dir: home_dir.into(),
                    shell: shell.into(),
                }));
            }
            libc::EINTR => {}
            libc::ERANGE if buffer.len() < MAX_RECORD_BYTES => buffer.resize(buffer.len() * 2, 0),
            code => return Err(io::Error::from_raw_os_error(code)),
        }
    }
}

/// Copies a C string; null becomes an empty string.
///
/// # Safety
///
/// `value` must be null or point to a NUL-terminated string that stays valid during the call.
unsafe fn copy_c_string(value: *const c_char) -> OsString {
    if value.is_null() {
        return OsString::new();
    }
    // SAFETY: the caller guarantees a valid NUL-terminated string.
    let value = unsafe { CStr::from_ptr(value) };
    OsStr::from_bytes(value.to_bytes()).to_owned()
}

pub fn hostname() -> io::Result<String> {
    let mut buffer = [0_u8; HOSTNAME_BYTES];
    // SAFETY: `buffer` is writable for the length passed.
    if unsafe { libc::gethostname(buffer.as_mut_ptr().cast(), buffer.len()) } != 0 {
        return Err(io::Error::last_os_error());
    }
    // A truncated name may have no terminator.
    let name = buffer.split(|&byte| byte == 0).next().unwrap_or_default();
    String::from_utf8(name.to_vec())
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))
}

/// The name that the user gave this computer in System Settings. `None` where the system has no
/// such name; use [`hostname`] there.
pub fn computer_name() -> Option<String> {
    read_computer_name().filter(|name| !name.trim().is_empty())
}

#[cfg(target_os = "macos")]
fn read_computer_name() -> Option<String> {
    use crate::apple::{CFIndex, CFTypeRef, CoreFoundation, K_CF_STRING_ENCODING_UTF8, Library};

    const SYSTEM_CONFIGURATION: &CStr =
        c"/System/Library/Frameworks/SystemConfiguration.framework/SystemConfiguration";
    /// The system limits the name to 63 UTF-8 bytes; a longer one is not read.
    const NAME_BYTES: usize = 256;

    let core = CoreFoundation::load().ok()?;
    let library = Library::open(SYSTEM_CONFIGURATION).ok()?;
    // SAFETY: the type matches the signature in SCDynamicStoreCopySpecific.h.
    let copy_name: unsafe extern "C" fn(CFTypeRef, *mut u32) -> CFTypeRef =
        unsafe { library.function(c"SCDynamicStoreCopyComputerName") }.ok()?;
    // SAFETY: the type matches the signature in CFString.h.
    let get_c_string: unsafe extern "C" fn(CFTypeRef, *mut c_char, CFIndex, u32) -> u8 =
        unsafe { core.library.function(c"CFStringGetCString") }.ok()?;
    // SAFETY: a null store selects a temporary one, and a null encoding is not written.
    let name = unsafe { copy_name(ptr::null(), ptr::null_mut()) };
    // SAFETY: a `Copy` result is owned by this function and released only by the `CfObject`.
    let name = unsafe { core.own(name, c"SCDynamicStoreCopyComputerName") }.ok()?;
    let mut buffer = [0_u8; NAME_BYTES];
    // SAFETY: `name` is a live CFString, and `buffer` is writable for the length passed.
    let copied = unsafe {
        get_c_string(
            name.as_ptr(),
            buffer.as_mut_ptr().cast(),
            buffer.len().cast_signed(),
            K_CF_STRING_ENCODING_UTF8,
        )
    };
    if copied == 0 {
        return None;
    }
    let name = CStr::from_bytes_until_nul(&buffer).ok()?;
    name.to_str().ok().map(str::to_owned)
}

#[cfg(not(target_os = "macos"))]
fn read_computer_name() -> Option<String> {
    None
}

/// Identifier of this computer that survives a reinstall of Sigo: `IOPlatformUUID` on macOS and
/// `/etc/machine-id` on Linux. `None` where it cannot be read, such as in a minimal container.
///
/// It identifies the hardware across accounts, so it must never leave the computer or reach a log.
pub fn platform_id() -> Option<SecretString> {
    read_platform_id().map(SecretString::new)
}

#[cfg(target_os = "macos")]
fn read_platform_id() -> Option<String> {
    let mut id = [0_u8; 16];
    let timeout = libc::timespec {
        tv_sec: 1,
        tv_nsec: 0,
    };
    // SAFETY: `id` is writable for the 16 bytes of a `uuid_t`, and `timeout` outlives the call.
    if unsafe { libc::gethostuuid(id.as_mut_ptr(), &raw const timeout) } != 0 || id == [0; 16] {
        return None;
    }
    let mut text = String::with_capacity(36);
    for (index, byte) in id.iter().enumerate() {
        if matches!(index, 4 | 6 | 8 | 10) {
            text.push('-');
        }
        // Writing to a `String` cannot fail.
        let _ = write!(text, "{byte:02X}");
    }
    Some(text)
}

#[cfg(target_os = "linux")]
fn read_platform_id() -> Option<String> {
    let id = std::fs::read_to_string("/etc/machine-id").ok()?;
    let id = id.trim();
    // `uninitialized` and an empty file are documented states of a computer without an ID.
    let valid = id.len() == 32 && id.bytes().all(|byte| byte.is_ascii_hexdigit());
    valid.then(|| id.to_owned())
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn read_platform_id() -> Option<String> {
    None
}
