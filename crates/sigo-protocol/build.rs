use std::fs;
use std::path::{Path, PathBuf};

use prost::Message as _;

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

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let manifest_dir = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR")?);
    let proto_root = manifest_dir.join("../../proto");
    let sigo_root = proto_root.join("sigo");
    println!("cargo:rerun-if-changed={}", proto_root.display());

    let mut proto_files = Vec::new();
    collect_proto_files(&sigo_root, &mut proto_files)?;
    proto_files.sort();

    let fds = protox::compile(&proto_files, [&proto_root])?;

    let out_dir = PathBuf::from(std::env::var("OUT_DIR")?);
    let descriptor_path = out_dir.join("file_descriptor_set.bin");
    fs::write(&descriptor_path, fds.encode_to_vec())?;

    prost_build::Config::new()
        // `sigo-rpc` is the only compiler of `rpc.proto` (ADR-0081).
        .extern_path(".sigo.rpc.v1", "::sigo_rpc::wire")
        .compile_fds(fds)?;
    Ok(())
}
