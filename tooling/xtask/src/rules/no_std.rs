//! Machine crates declare `no_std`, so the compiler keeps std I/O, threads and clocks out of their
//! production code (ADR-0087 section 10, ADR-0097 section 8).

use syn::{Attribute, Meta};

use crate::Violation;
use crate::rules::machine::is_machine;
use crate::source::{CrateSources, Sources, nested_metas};

/// Unit tests link std through the test harness; production builds do not.
const ATTRIBUTE: &str = "#![cfg_attr(not(test), no_std)]";

pub(crate) fn check(sources: &Sources) -> Vec<Violation> {
    sources
        .crates
        .iter()
        .filter(|krate| is_machine(&krate.name))
        .filter(|krate| !declares_no_std(krate))
        .map(|krate| {
            Violation::new(
                format!("{}/src/lib.rs", krate.dir),
                1,
                format!(
                    "machine crate '{}' must declare `{ATTRIBUTE}` and `extern crate alloc;` in src/lib.rs so the compiler keeps std I/O, threads and clocks out; import `alloc`/`core` items instead of `std` ones (ADR-0087 section 10, ADR-0097 section 8)",
                    krate.name
                ),
            )
        })
        .collect()
}

fn declares_no_std(krate: &CrateSources) -> bool {
    let root = format!("{}/src/lib.rs", krate.dir);
    krate
        .files
        .iter()
        .find(|file| file.path == root)
        .is_some_and(|file| file.ast.attrs.iter().any(is_no_std))
}

/// `#![no_std]`, or `#![cfg_attr(not(test), no_std)]`, which drops std everywhere but unit tests.
fn is_no_std(attr: &Attribute) -> bool {
    match &attr.meta {
        Meta::Path(path) => path.is_ident("no_std"),
        Meta::List(list) if list.path.is_ident("cfg_attr") => match nested_metas(list).as_slice() {
            [Meta::List(predicate), attrs @ ..] => {
                predicate.path.is_ident("not")
                    && matches!(nested_metas(predicate).as_slice(), [Meta::Path(test)] if test.is_ident("test"))
                    && attrs
                        .iter()
                        .any(|meta| matches!(meta, Meta::Path(path) if path.is_ident("no_std")))
            }
            _ => false,
        },
        _ => false,
    }
}
