//! Build errors of the service generator, on protos that must not compile.

#[path = "../codegen/service_generator.rs"]
mod service_generator;

use std::path::{Path, PathBuf};

use service_generator::SigoServiceGenerator;

/// Runs the option checks of the build on `service` declarations and returns the build error.
fn build_error(name: &str, services: &str) -> Option<String> {
    let dir = PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join(name);
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join(format!("{name}.proto"));
    std::fs::write(
        &file,
        format!(
            "syntax = \"proto3\";\npackage sigo.broken.v1;\nimport \"sigo/rpc/v1/rpc.proto\";\n\
             message Empty {{}}\n{services}"
        ),
    )
    .unwrap();
    let proto_root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../proto");
    let mut compiler = protox::Compiler::new([dir, proto_root]).unwrap();
    compiler.include_imports(true).open_files([file]).unwrap();
    SigoServiceGenerator::new(&compiler.descriptor_pool())
        .err()
        .map(|err| err.to_string())
}

#[test]
fn a_method_without_a_policy_fails_the_build_and_is_named() {
    let error = build_error(
        "missing",
        "service Open {
            rpc First(Empty) returns (Empty);
            rpc Guarded(Empty) returns (Empty) {
                option (sigo.rpc.v1.auth) = AUTH_POLICY_LOCAL_OWNER;
            }
            rpc Second(Empty) returns (stream Empty);
        }",
    )
    .unwrap();
    assert!(error.contains("/sigo.broken.v1.Open/First"), "{error}");
    assert!(error.contains("/sigo.broken.v1.Open/Second"), "{error}");
    assert!(!error.contains("Guarded"), "{error}");
}

#[test]
fn an_unspecified_policy_is_no_policy() {
    let error = build_error(
        "unspecified_default",
        "service Open {
            option (sigo.rpc.v1.default_auth) = AUTH_POLICY_UNSPECIFIED;
            rpc Call(Empty) returns (Empty);
        }",
    )
    .unwrap();
    assert!(error.contains("/sigo.broken.v1.Open/Call"), "{error}");
}

#[test]
fn an_unspecified_method_policy_does_not_fall_back_to_the_service() {
    let error = build_error(
        "unspecified_method",
        "service Open {
            option (sigo.rpc.v1.default_auth) = AUTH_POLICY_WORKBENCH;
            rpc Call(Empty) returns (Empty) {
                option (sigo.rpc.v1.auth) = AUTH_POLICY_UNSPECIFIED;
            }
        }",
    )
    .unwrap();
    assert!(error.contains("/sigo.broken.v1.Open/Call"), "{error}");
}

#[test]
fn a_streaming_method_cannot_run_to_completion() {
    let error = build_error(
        "streaming_completion",
        "service Open {
            option (sigo.rpc.v1.default_auth) = AUTH_POLICY_WORKBENCH;
            rpc Call(Empty) returns (stream Empty) {
                option (sigo.rpc.v1.runs_to_completion) = true;
            }
        }",
    )
    .unwrap();
    assert!(error.contains("/sigo.broken.v1.Open/Call"), "{error}");
    assert!(error.contains("runs_to_completion"), "{error}");
}

#[test]
fn a_service_default_covers_its_methods() {
    let error = build_error(
        "default",
        "service Closed {
            option (sigo.rpc.v1.default_auth) = AUTH_POLICY_LOCAL_OWNER;
            rpc Call(Empty) returns (Empty);
        }",
    );
    assert_eq!(error, None);
}

#[test]
fn a_proto_file_without_importing_rpc_options_still_fails_the_build() {
    let dir = PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join("no_rpc_import");
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("no_rpc_import.proto");
    std::fs::write(
        &file,
        "syntax = \"proto3\";\npackage sigo.broken.v1;\nmessage Empty {}\n\
         service Unprotected { rpc Leak(Empty) returns (Empty); }\n",
    )
    .unwrap();
    let proto_root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../proto");
    let rpc_proto = proto_root.join("sigo/rpc/v1/rpc.proto");
    let mut compiler = protox::Compiler::new([dir, proto_root]).unwrap();
    compiler
        .include_imports(true)
        .open_files([file, rpc_proto])
        .unwrap();
    let error = SigoServiceGenerator::new(&compiler.descriptor_pool())
        .err()
        .expect("missing AuthPolicy must fail build")
        .to_string();
    assert!(
        error.contains("/sigo.broken.v1.Unprotected/Leak"),
        "{error}"
    );
}
