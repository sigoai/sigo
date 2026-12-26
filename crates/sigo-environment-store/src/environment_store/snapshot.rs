use std::fs::{self, Metadata};
#[cfg(unix)]
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::{Connection, OpenFlags};
use url::Url;

pub(super) fn read_sqlite_snapshot<T>(
    path: &Path,
    initial: &Metadata,
    read: impl FnOnce(&Connection) -> rusqlite::Result<T>,
) -> Option<T> {
    let mut wal_os = path.as_os_str().to_os_string();
    wal_os.push("-wal");
    let wal_path = PathBuf::from(wal_os);
    let has_wal = wal_path.exists();

    let conn = if has_wal {
        Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .ok()?
    } else {
        let mut uri = Url::from_file_path(path).ok()?;
        uri.set_query(Some("immutable=1"));
        Connection::open_with_flags(
            uri.as_str(),
            OpenFlags::SQLITE_OPEN_READ_ONLY
                | OpenFlags::SQLITE_OPEN_URI
                | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .ok()?
    };
    let _ = conn.busy_timeout(Duration::ZERO);
    let value = read(&conn).ok()?;
    drop(conn);

    if !has_wal {
        let current = fs::symlink_metadata(path).ok()?;
        if !same_file_snapshot(initial, &current) || wal_path.exists() {
            return None;
        }
    }
    Some(value)
}

fn same_file_snapshot(a: &Metadata, b: &Metadata) -> bool {
    #[cfg(unix)]
    {
        a.ino() == b.ino()
            && a.len() == b.len()
            && a.mtime() == b.mtime()
            && a.mtime_nsec() == b.mtime_nsec()
    }
    #[cfg(not(unix))]
    {
        a.len() == b.len() && a.modified().ok() == b.modified().ok()
    }
}
