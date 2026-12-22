//! Machine crates declare `no_std` (ADR-0087 section 10, ADR-0096 section 8).

use crate::support::Fixture;
use xtask::Rule;

const RULES: &[Rule] = &[Rule::MachineNoStd];

#[test]
fn machine_crates_that_declare_no_std_pass_and_other_crates_are_free() {
    let fixture = Fixture::new("no-std-pass");
    fixture
        .member("sigo-terminal-machine", "")
        .write(
            "crates/sigo-terminal-machine/src/lib.rs",
            "//! Fixture.\n\n#![cfg_attr(not(test), no_std)]\n\nextern crate alloc;\n",
        )
        .member("sigo-layout-machine", "")
        .write(
            "crates/sigo-layout-machine/src/lib.rs",
            "//! Fixture.\n#![no_std]\n",
        )
        .member("sigo-terminal-client", "");
    assert_eq!(fixture.violations(RULES), Vec::<String>::new());
}

#[test]
fn a_machine_crate_on_std_in_production_fails_at_its_crate_root() {
    let fixture = Fixture::new("no-std-missing");
    fixture
        .member("sigo-environment-machine", "")
        // Drops std only in tests: the production build keeps it.
        .member("sigo-layout-machine", "")
        .write(
            "crates/sigo-layout-machine/src/lib.rs",
            "//! Fixture.\n#![cfg_attr(test, no_std)]\n",
        );
    assert_eq!(
        fixture.violations(RULES),
        [
            "crates/sigo-environment-machine/src/lib.rs:1: machine crate 'sigo-environment-machine' must declare `#![cfg_attr(not(test), no_std)]` and `extern crate alloc;` in src/lib.rs so the compiler keeps std I/O, threads and clocks out; import `alloc`/`core` items instead of `std` ones (ADR-0087 section 10, ADR-0096 section 8)",
            "crates/sigo-layout-machine/src/lib.rs:1: machine crate 'sigo-layout-machine' must declare `#![cfg_attr(not(test), no_std)]` and `extern crate alloc;` in src/lib.rs so the compiler keeps std I/O, threads and clocks out; import `alloc`/`core` items instead of `std` ones (ADR-0087 section 10, ADR-0096 section 8)",
        ]
    );
}
