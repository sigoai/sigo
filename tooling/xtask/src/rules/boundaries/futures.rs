//! One shared alias for boxed futures (ADR-0103 section 7).

use syn::{GenericArgument, ItemType, PathArguments, Type, TypeParamBound};

use super::Checks;

pub(super) fn duplicates(checks: &Checks<'_>, item: &ItemType) -> bool {
    let Type::Path(outer) = &*item.ty else {
        return false;
    };
    let name = checks.resolve(&outer.path);
    if name == "sigo_types::BoxFuture" || name == "BoxFuture" {
        // RPC names two concrete handler results, leaving the future shape to sigo-types.
        return !(checks.krate == "sigo-rpc"
            && item.generics.params.is_empty()
            && matches!(
                item.ident.to_string().as_str(),
                "RpcHandlerFuture" | "RawStreamFuture"
            ));
    }
    if !name.ends_with("::Pin") && name != "Pin" {
        return false;
    }
    let Some(Type::Path(boxed)) = argument(&outer.path) else {
        return false;
    };
    let name = checks.resolve(&boxed.path);
    if !name.ends_with("::Box") && name != "Box" {
        return false;
    }
    let Some(Type::TraitObject(object)) = argument(&boxed.path) else {
        return false;
    };
    let future = object.bounds.iter().any(|bound| {
        matches!(bound, TypeParamBound::Trait(trait_) if {
            let name = checks.resolve(&trait_.path);
            name == "Future" || name.ends_with("::Future")
        })
    });
    future && !(checks.krate == "sigo-types" && item.ident == "BoxFuture")
}

fn argument(path: &syn::Path) -> Option<&Type> {
    let PathArguments::AngleBracketed(args) = &path.segments.last()?.arguments else {
        return None;
    };
    match args.args.first()? {
        GenericArgument::Type(ty) => Some(ty),
        _ => None,
    }
}
