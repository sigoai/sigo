//! The Host cannot open the Runtime's SQLite database (ADR-0082).
//! This wake hint covers the gap between a committed start and the next snapshot.

use std::fs;
use std::io;
use std::path::Path;

const ROUTINE_FILE: &str = "routine-recovery";
const FILE: &str = "unfinished-attempts";

pub fn has_unfinished_attempts(state_dir: &Path) -> bool {
    state_dir.join(FILE).exists()
}

/// The Runtime's single writer sets the hint before committing a start and clears it only
/// after committing the final end. A crash can cause an extra wake. Opening the store
/// reconciles the hint with the authoritative rows, including after a rollback.
pub fn set_unfinished_attempts(state_dir: &Path, unfinished: bool) -> io::Result<()> {
    set_hint(state_dir, FILE, unfinished)
}

pub fn routine_recovery_needed(state_dir: &Path) -> bool {
    state_dir.join(ROUTINE_FILE).exists()
}

/// Keep this hint from before the first hit commit until the final Runtime snapshot.
/// A crash before commit costs one extra wake. SQLite still decides which turns run.
pub fn set_routine_recovery(state_dir: &Path, needed: bool) -> io::Result<()> {
    set_hint(state_dir, ROUTINE_FILE, needed)
}

fn set_hint(state_dir: &Path, file: &str, unfinished: bool) -> io::Result<()> {
    let path = state_dir.join(file);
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
