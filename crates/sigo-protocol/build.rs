use std::error::Error;
use std::fs;
use std::io::Write as _;
use std::path::{Path, PathBuf};

use flate2::Compression;
use flate2::write::ZlibEncoder;
use prost::Message as _;
use service_generator::SigoServiceGenerator;

#[path = "codegen/service_generator.rs"]
mod service_generator;

fn collect_proto_files(dir: &Path, out: &mut Vec<PathBuf>) -> std::io::Result<()> {
    println!("cargo:rerun-if-changed={}", dir.display());
    let mut entries: Vec<PathBuf> = fs::read_dir(dir)?
        .filter_map(|e| e.ok().map(|entry| entry.path()))
        .collect();
    entries.sort();
    for path in entries {
        if path.is_dir() {
            collect_proto_files(&path, out)?;
        } else if path.extension().and_then(|ext| ext.to_str()) == Some("proto") {
            println!("cargo:rerun-if-changed={}", path.display());
            out.push(path);
        }
    }
    Ok(())
}

/// Generates the messages and services of `protos` into `out_dir`.
fn generate(protos: &[PathBuf], includes: &[&Path], out_dir: &Path) -> Result<(), Box<dyn Error>> {
    let mut compiler = protox::Compiler::new(includes)?;
    compiler.include_imports(true).include_source_info(true);
    compiler.open_files(protos)?;
    let pool = compiler.descriptor_pool();
    let services = SigoServiceGenerator::new(&pool)?;

    let mut descriptors = compiler.file_descriptor_set();
    // Only the option declarations in `rpc.proto` import it, and those exist at build time only.
    descriptors
        .file
        .retain(|file| file.name() != "google/protobuf/descriptor.proto");

    let mut config = prost_build::Config::new();
    config.skip_debug([
        ".sigo.runtime.v1.AuthorizeRelayRequestResponse",
        ".sigo.chat_apps.v1.ConnectChatAccountRequest",
        ".sigo.chat_apps.v1.TelegramCredential",
        ".sigo.chat_apps.v1.LarkCredential",
        ".sigo.chat_apps.v1.GetPairingLinkResponse",
    ]);
    // The native Desktop hands the Chat state to its views as JSON in the shape protobuf-es gives
    // it (ADR-0102). Requests name a terminal and never go there.
    for message in pool.all_messages().filter(|message| {
        let names = |field| message.get_field_by_name(field).is_some();
        message.package_name() == "sigo.chat.v1" && !names("terminal") && !names("terminals")
    }) {
        let name = format!(".{}", message.full_name());
        config.type_attribute(
            &name,
            "#[derive(::serde::Serialize)] #[serde(rename_all = \"camelCase\")]",
        );
        for oneof in message.oneofs().filter(|oneof| !oneof.is_synthetic()) {
            config.type_attribute(
                format!("{name}.{}", oneof.name()),
                "#[serde(tag = \"case\", content = \"value\")]",
            );
        }
    }
    config
        .out_dir(out_dir)
        // A connection with its reviewed tools, beside the short answer that opens a page.
        .boxed(".sigo.connectors.v2.AddMcpServerResponse.outcome.added")
        .boxed(".sigo.connectors.v2.PollConnectorDeviceSignInResponse.outcome.done")
        // `sigo-rpc` is the only compiler of `rpc.proto` (ADR-0081).
        .extern_path(".sigo.rpc.v1", "::sigo_rpc::wire")
        .service_generator(Box::new(services))
        .compile_fds(descriptors)?;
    Ok(())
}

fn main() -> Result<(), Box<dyn Error>> {
    let manifest_dir = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR")?);
    let out_dir = PathBuf::from(std::env::var("OUT_DIR")?);
    let proto_root = manifest_dir.join("../../proto");
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=codegen");

    let mut protos = Vec::new();
    collect_proto_files(&proto_root.join("sigo"), &mut protos)?;
    protos.sort();
    generate(&protos, &[&proto_root], &out_dir)?;

    // Export the embedded runtime descriptor without source info and without external imports
    // (ADR-0081 section 2), excluding internal daemon <-> runtime and desktop Web bridge schemas.
    let public_protos: Vec<PathBuf> = protos
        .iter()
        .filter(|path| {
            !path.starts_with(proto_root.join("sigo/runtime"))
                && !path.ends_with(Path::new("sigo/handoff/v1/internal.proto"))
                && !path
                    .components()
                    .any(|component| component.as_os_str() == "desktop_bridge")
        })
        .cloned()
        .collect();
    let mut runtime_compiler = protox::Compiler::new([&proto_root])?;
    runtime_compiler
        .include_imports(false)
        .include_source_info(false);
    runtime_compiler.open_files(&public_protos)?;
    let descriptors = runtime_compiler.file_descriptor_set();
    // Compressed, because only `sigo api` reads it and it is a quarter of the size.
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::best());
    encoder.write_all(&descriptors.encode_to_vec())?;
    fs::write(
        out_dir.join("file_descriptor_set.bin.zz"),
        encoder.finish()?,
    )?;

    // A service with every policy and call shape. Only `tests/generated_service.rs` includes it.
    let fixtures = manifest_dir.join("tests/fixtures");
    let fixture = fixtures.join("fixture.proto");
    println!("cargo:rerun-if-changed={}", fixture.display());
    let fixture_out = out_dir.join("fixture");
    fs::create_dir_all(&fixture_out)?;
    generate(&[fixture], &[&fixtures, &proto_root], &fixture_out)?;
    Ok(())
}
