// Configuring mimalloc on Linux musl is the only production `unsafe` outside `sigo-platform`.
#![cfg_attr(
    not(all(target_os = "linux", target_env = "musl")),
    forbid(unsafe_code)
)]

#[cfg(all(target_os = "linux", target_env = "musl"))]
#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

#[cfg(all(target_os = "linux", target_env = "musl"))]
mod linux_allocator {
    // Stable enum values from mimalloc's `mi_option_e` (both v2 and v3 headers):
    // mi_option_arena_eager_commit = 4, mi_option_purge_delay = 15.
    // SIGO-819 showed these reduce Linux musl idle PSS by ~7.5 MiB.
    const MI_OPTION_ARENA_EAGER_COMMIT: libmimalloc_sys::mi_option_t = 4;
    const MI_OPTION_PURGE_DELAY: libmimalloc_sys::mi_option_t = 15;

    pub fn configure() {
        // SAFETY: `mi_option_set` updates mimalloc's global option table and is safe to call
        // at process startup before multi-threaded daemon work begins.
        unsafe {
            libmimalloc_sys::mi_option_set(MI_OPTION_ARENA_EAGER_COMMIT, 0);
            libmimalloc_sys::mi_option_set(MI_OPTION_PURGE_DELAY, 0);
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn configures_mimalloc_options() {
            configure();
            // SAFETY: `mi_option_get` reads mimalloc's global option table.
            unsafe {
                assert_eq!(
                    libmimalloc_sys::mi_option_get(MI_OPTION_ARENA_EAGER_COMMIT),
                    0
                );
                assert_eq!(libmimalloc_sys::mi_option_get(MI_OPTION_PURGE_DELAY), 0);
            }
        }
    }
}

fn main() {
    #[cfg(all(target_os = "linux", target_env = "musl"))]
    linux_allocator::configure();

    std::process::exit(sigo::run_env());
}
