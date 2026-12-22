//! Identity of the current user and machine.

use std::ffi::{CStr, OsStr, OsString, c_char};
use std::io;
use std::mem::MaybeUninit;
use std::os::unix::ffi::OsStrExt;
use std::path::PathBuf;
use std::ptr;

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
