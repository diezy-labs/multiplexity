use super::{process, runtime};
use crate::{AppError, AppState};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::io::AsyncWriteExt;

pub const VERSION: &str = "0.174.0";
const RELEASE: &str = "https://github.com/openai/codex/releases/download/rust-v0.174.0";
static INSTALL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Clone, Copy)]
struct Artifact {
    entry: &'static str,
    bytes: u64,
    digest: &'static str,
}

fn artifact() -> Option<Artifact> {
    let (entry, bytes, digest) = match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "x86_64") => (
            "codex-x86_64-apple-darwin",
            121_166_866,
            "aa52912c59d71e6bfd61ec8af2b5da193a36a333fb54bb81cc2a51da45d5957c",
        ),
        ("macos", "aarch64") => (
            "codex-aarch64-apple-darwin",
            111_757_402,
            "129aec211a2fcaffc7292fca4b7d9a413daa87b1cb562b83b31ed3058bb222d0",
        ),
        ("windows", "x86_64") => (
            "codex-x86_64-pc-windows-msvc.exe",
            128_149_324,
            "be31880752bd4c4936beb41cd803794f664a608e4f6e0a20a696e5c75dbb7ebc",
        ),
        ("windows", "aarch64") => (
            "codex-aarch64-pc-windows-msvc.exe",
            117_762_805,
            "21698b13d7d478f9e37eee875c8e1a2089077909d5362f01407f1b69333318dc",
        ),
        _ => return None,
    };
    Some(Artifact {
        entry,
        bytes,
        digest,
    })
}

pub fn available() -> bool {
    artifact().is_some()
}

fn root(state: &AppState) -> PathBuf {
    state
        .data_dir
        .join("agent-tools")
        .join("codex")
        .join(VERSION)
}

fn filename() -> &'static str {
    if cfg!(windows) { "codex.exe" } else { "codex" }
}

pub fn path(state: &AppState) -> Option<PathBuf> {
    let path = root(state).join(filename());
    std::fs::symlink_metadata(&path)
        .ok()
        .filter(|metadata| metadata.file_type().is_file())?;
    Some(path)
}

pub async fn install(state: &AppState) -> Result<(), AppError> {
    let spec = artifact().ok_or_else(|| {
        AppError::bad_request("Use the official Codex installer on this platform.")
    })?;
    let _install = INSTALL
        .try_lock()
        .map_err(|_| AppError::bad_request("A runtime installation is already in progress."))?;
    if path(state).is_some() {
        return Ok(());
    }
    let destination = root(state);
    tokio::fs::create_dir_all(&destination)
        .await
        .map_err(|_| install_error())?;
    let stage = tempfile::tempdir_in(&destination).map_err(|_| install_error())?;
    let archive = stage.path().join("download.tar.gz");
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(240))
        .build()
        .map_err(|_| install_error())?;
    let mut response = client
        .get(format!("{RELEASE}/{}.tar.gz", spec.entry))
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|_| {
            AppError::bad_request("Unable to download Codex from the official release.")
        })?;
    let mut file = tokio::fs::File::create(&archive)
        .await
        .map_err(|_| install_error())?;
    let mut hash = Sha256::new();
    let mut size = 0u64;
    while let Some(chunk) = response.chunk().await.map_err(|_| install_error())? {
        size += chunk.len() as u64;
        if size > spec.bytes {
            return Err(AppError::bad_request(
                "The download exceeds the pinned release size.",
            ));
        }
        hash.update(&chunk);
        file.write_all(&chunk).await.map_err(|_| install_error())?;
    }
    file.flush().await.map_err(|_| install_error())?;
    drop(file);
    if size != spec.bytes || hex::encode(hash.finalize()) != spec.digest {
        return Err(AppError::bad_request(
            "The download does not match the pinned Codex release digest.",
        ));
    }
    let candidate = stage.path().join(filename());
    let binary = candidate.clone();
    tokio::task::spawn_blocking(move || extract(&archive, &binary, spec.entry))
        .await
        .map_err(|_| install_error())?
        .map_err(|_| install_error())?;
    let mut rpc = process::Rpc::spawn(
        &candidate,
        &["app-server"],
        stage.path(),
        Some(("CODEX_HOME", stage.path())),
    )?;
    tokio::time::timeout(Duration::from_secs(15), runtime::initialize_codex(&mut rpc))
        .await
        .map_err(|_| AppError::bad_request("The downloaded runtime did not respond."))??;
    rpc.stop().await;
    tokio::fs::rename(&candidate, destination.join(filename()))
        .await
        .map_err(|_| install_error())?;
    Ok(())
}

fn extract(archive: &Path, binary: &Path, expected: &str) -> io::Result<()> {
    let reader = flate2::read::GzDecoder::new(File::open(archive)?);
    let mut archive = tar::Archive::new(reader);
    for entry in archive.entries()? {
        let mut entry = entry?;
        if entry.path()?.as_ref() != Path::new(expected) || !entry.header().entry_type().is_file() {
            continue;
        }
        if entry.size() > 450_000_000 {
            break;
        }
        let mut options = File::options();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o700);
        }
        io::copy(&mut entry, &mut options.open(binary)?)?;
        return Ok(());
    }
    Err(io::Error::new(
        io::ErrorKind::InvalidData,
        "Expected Codex executable missing",
    ))
}

fn install_error() -> AppError {
    AppError::bad_request("Cannot prepare the managed Codex runtime.")
}
