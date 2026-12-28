//! The Host cannot open the Runtime's SQLite database (ADR-0082).
//! This wake hint covers the gap between a committed start and the next snapshot.

use std::fs;
use std::io;
use std::path::Path;

const FILE: &str = "unfinished-attempts";

pub fn has_unfinished_attempts(state_dir: &Path) -> bool {
    state_dir.join(FILE).exists()
}

/// The Runtime's single writer sets the hint before committing a start and clears it only
/// after committing the final end. A crash can cause an extra wake. Opening the store
/// reconciles the hint with the authoritative rows, including after a rollback.
pub fn set_unfinished_attempts(state_dir: &Path, unfinished: bool) -> io::Result<()> {
    let path = state_dir.join(FILE);
    if path.exists() == unfinished {
        return Ok(());
    }
    if unfinished {
        fs::File::create_new(path)?.sync_all()?;
        fs::File::open(state_dir)?.sync_all()?;
    } else {
        fs::remove_file(path)?;
    }
    Ok(())
}
