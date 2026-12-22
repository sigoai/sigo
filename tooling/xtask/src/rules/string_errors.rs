//! Production code returns typed errors, never `Result<_, String>` (ADR-0080).

use syn::visit::{self, Visit};
use syn::{GenericArgument, PathArguments, Type};

use crate::Violation;
use crate::source::{Sources, line, path_text};

pub(crate) fn check(sources: &Sources) -> Vec<Violation> {
    let mut violations = Vec::new();
    for krate in &sources.crates {
        for (path, file) in krate.production() {
            let mut finder = Finder {
                path,
                violations: &mut violations,
            };
            finder.visit_file(file);
        }
    }
    violations
}

struct Finder<'a> {
    path: &'a str,
    violations: &'a mut Vec<Violation>,
}

impl<'ast> Visit<'ast> for Finder<'_> {
    fn visit_path_segment(&mut self, segment: &'ast syn::PathSegment) {
        if segment.ident == "Result" && has_string_error(&segment.arguments) {
            self.violations.push(Violation::new(
                self.path,
                line(segment.ident.span()),
                "production code must not return Result<..., String>: return a typed error (a `thiserror` enum) so callers can match on it (ADR-0080)",
            ));
        }
        visit::visit_path_segment(self, segment);
    }
}

/// `<T, String>`, with `String` bare or as `std::string::String` / `alloc::string::String`.
fn has_string_error(arguments: &PathArguments) -> bool {
    let PathArguments::AngleBracketed(arguments) = arguments else {
        return false;
    };
    let mut types = arguments.args.iter().filter_map(|argument| match argument {
        GenericArgument::Type(ty) => Some(ty),
        _ => None,
    });
    let Some(Type::Path(error)) = types.nth(1) else {
        return false;
    };
    error.qself.is_none()
        && matches!(
            path_text(&error.path).as_str(),
            "String" | "std::string::String" | "alloc::string::String"
        )
}
