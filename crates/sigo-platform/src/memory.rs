//! How short the computer is of memory.

/// What the operating system says about its free memory.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum MemoryPressure {
    Normal,
    /// A cache should give memory back.
    Short,
    /// Programs are about to be stopped or swapped out.
    Critical,
}

/// The pressure now. `Normal` when the system does not tell.
#[must_use]
pub fn memory_pressure() -> MemoryPressure {
    read().unwrap_or(MemoryPressure::Normal)
}

/// The level that the kernel also sends to programs which watch for memory pressure.
#[cfg(target_os = "macos")]
fn read() -> Option<MemoryPressure> {
    let mut level: libc::c_int = 0;
    let mut size = size_of::<libc::c_int>();
    // SAFETY: the name is a C string, and `level` and `size` are writable and describe each other.
    let result = unsafe {
        libc::sysctlbyname(
            c"kern.memorystatus_vm_pressure_level".as_ptr(),
            (&raw mut level).cast(),
            &raw mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    (result == 0).then_some(match level {
        4 => MemoryPressure::Critical,
        2 => MemoryPressure::Short,
        _ => MemoryPressure::Normal,
    })
}

#[cfg(not(target_os = "macos"))]
fn read() -> Option<MemoryPressure> {
    from_meminfo(&std::fs::read_to_string("/proc/meminfo").ok()?)
}

#[cfg(any(test, not(target_os = "macos")))]
fn from_meminfo(text: &str) -> Option<MemoryPressure> {
    let kilobytes = |name: &str| {
        let line = text.lines().find_map(|line| line.strip_prefix(name))?;
        line.split_whitespace().next()?.parse::<u64>().ok()
    };
    let (total, available) = (kilobytes("MemTotal:")?, kilobytes("MemAvailable:")?);
    Some(if available < total / 20 {
        MemoryPressure::Critical
    } else if available < total / 10 {
        MemoryPressure::Short
    } else {
        MemoryPressure::Normal
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_system_tells_its_pressure() {
        assert!(read().is_some());
    }

    #[test]
    fn available_memory_makes_the_pressure_on_linux() {
        let pressure = |available: u32| {
            from_meminfo(&format!(
                "MemTotal:       1000 kB\nMemFree:          10 kB\nMemAvailable:   {available} kB\n"
            ))
        };
        assert_eq!(pressure(100), Some(MemoryPressure::Normal));
        assert_eq!(pressure(99), Some(MemoryPressure::Short));
        assert_eq!(pressure(49), Some(MemoryPressure::Critical));
        assert_eq!(from_meminfo("MemTotal: 1000 kB\n"), None);
    }
}
