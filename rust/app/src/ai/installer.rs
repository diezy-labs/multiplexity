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
const STAGE_PREFIX: &str = "stage-";
static INSTALL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Clone, Copy)]
struct Artifact {
    entry: &'static str,
    bytes: u64,
    digest: &'static str,
    host: Part,
}

/// One pinned release archive holding a single executable.
#[derive(Clone, Copy)]
struct Part {
    entry: &'static str,
    bytes: u64,
    digest: &'static str,
}

fn artifact() -> Option<Artifact> {
    let (entry, bytes, digest, host) = match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "x86_64") => (
            "codex-x86_64-apple-darwin",
            121_166_866,
            "aa52912c59d71e6bfd61ec8af2b5da193a36a333fb54bb81cc2a51da45d5957c",
            Part {
                entry: "codex-code-mode-host-x86_64-apple-darwin",
                bytes: 22_621_184,
                digest: "782174065dfcc0f995354207a3c2f164071754d9550f2ff83277bd9a01c9d7d6",
            },
        ),
        ("macos", "aarch64") => (
            "codex-aarch64-apple-darwin",
            111_757_402,
            "129aec211a2fcaffc7292fca4b7d9a413daa87b1cb562b83b31ed3058bb222d0",
            Part {
                entry: "codex-code-mode-host-aarch64-apple-darwin",
                bytes: 21_021_134,
                digest: "d4d09c74f279325169f886aff4d0e0640a2131ce23d6d473be8fc9ea5409f058",
            },
        ),
        ("windows", "x86_64") => (
            "codex-x86_64-pc-windows-msvc.exe",
            128_149_324,
            "be31880752bd4c4936beb41cd803794f664a608e4f6e0a20a696e5c75dbb7ebc",
            Part {
                entry: "codex-code-mode-host-x86_64-pc-windows-msvc.exe",
                bytes: 26_373_652,
                digest: "b6cee815de047a422ad0f1e1b467a5a295bd5bd92fce898cbad2ae19dea98e7f",
            },
        ),
        ("windows", "aarch64") => (
            "codex-aarch64-pc-windows-msvc.exe",
            117_762_805,
            "21698b13d7d478f9e37eee875c8e1a2089077909d5362f01407f1b69333318dc",
            Part {
                entry: "codex-code-mode-host-aarch64-pc-windows-msvc.exe",
                bytes: 25_127_141,
                digest: "3ad4dfb1658dbfa12514e09186d8ddc84c0d3e14d784fb77469e12e4c0243ab7",
            },
        ),
        _ => return None,
    };
    Some(Artifact {
        entry,
        bytes,
        digest,
        host,
    })
}

impl Artifact {
    fn part(&self) -> Part {
        Part {
            entry: self.entry,
            bytes: self.bytes,
            digest: self.digest,
        }
    }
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

fn host_filename() -> &'static str {
    if cfg!(windows) {
        "codex-code-mode-host.exe"
    } else {
        "codex-code-mode-host"
    }
}

fn is_file(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|metadata| metadata.file_type().is_file())
}

/// A non-empty regular file that can be executed.
fn usable(path: &Path) -> bool {
    host_runnable(path) && size_of(path).is_some_and(|size| size > 0)
}

pub fn host_path(state: &AppState) -> Option<PathBuf> {
    let path = root(state).join(host_filename());
    usable(&path).then_some(path)
}

pub fn path(state: &AppState) -> Option<PathBuf> {
    let path = root(state).join(filename());
    usable(&path).then_some(path)
}

/// Codex finds its tool host next to its own executable; report when that file is missing.
pub async fn tools_issue(executable: &Path) -> Option<String> {
    let host = executable.with_file_name(host_filename());
    if usable(&host) {
        return None;
    }
    let version = codex_version(executable).await;
    Some(format!(
        "Codex tools are unavailable: the code-mode host for Codex {version} was not found at {}. Chat still works. Reinstall the managed runtime in AI Provider settings.",
        redact_path(&host)
    ))
}

#[cfg(unix)]
fn host_runnable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    is_file(path) && std::fs::metadata(path).is_ok_and(|m| m.permissions().mode() & 0o111 != 0)
}

#[cfg(not(unix))]
fn host_runnable(path: &Path) -> bool {
    is_file(path)
}

async fn codex_version(executable: &Path) -> String {
    let output = process::run(
        executable,
        &["--version".to_owned()],
        &std::env::temp_dir(),
        "",
        None,
        &tokio_util::sync::CancellationToken::new(),
        None,
        "",
        Duration::from_secs(8),
        false,
    )
    .await
    .unwrap_or_default();
    output
        .split_whitespace()
        .last()
        .filter(|v| {
            v.len() <= 32
                && v.chars()
                    .all(|c| c.is_ascii_alphanumeric() || ".-+".contains(c))
        })
        .unwrap_or("(unknown version)")
        .to_owned()
}

/// Absolute path with the home directory shown as `~`.
fn redact_path(path: &Path) -> String {
    let absolute = std::path::absolute(path).unwrap_or_else(|_| path.to_path_buf());
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"));
    match home
        .as_ref()
        .map(PathBuf::from)
        .and_then(|h| absolute.strip_prefix(h).ok().map(Path::to_path_buf))
    {
        Some(rest) => format!("~/{}", rest.display()),
        None => absolute.display().to_string(),
    }
    .chars()
    .filter(|c| !c.is_control())
    .collect()
}

/// Both executables are present and runnable.
pub fn started(state: &AppState) -> bool {
    root(state).is_dir()
}

pub fn complete(state: &AppState) -> bool {
    path(state).is_some() && host_path(state).is_some()
}

fn manifest_path(state: &AppState) -> PathBuf {
    root(state).join("install.json")
}

fn size_of(path: &Path) -> Option<u64> {
    std::fs::metadata(path).ok().map(|m| m.len())
}

fn recorded_size(state: &AppState, key: &str) -> Option<u64> {
    let text = std::fs::read_to_string(manifest_path(state)).ok()?;
    serde_json::from_str::<serde_json::Value>(&text).ok()?[key].as_u64()
}

/// Remove an executable that is empty, not executable, or differs from the size recorded at install.
fn discard_if_damaged(state: &AppState, file: &str, key: &str) {
    let target = root(state).join(file);
    if !is_file(&target) {
        return;
    }
    let size = size_of(&target).unwrap_or(0);
    let damaged = size == 0
        || !host_runnable(&target)
        || recorded_size(state, key).is_some_and(|expected| expected != size);
    if damaged {
        tracing::warn!(file, size, "removing damaged managed Codex file");
        let _ = std::fs::remove_file(&target);
    }
}

/// Delete staging directories that an interrupted install left behind (callers hold INSTALL).
fn clear_stale_stages(destination: &Path) {
    let Ok(entries) = std::fs::read_dir(destination) else {
        return;
    };
    for entry in entries.flatten() {
        if entry
            .file_name()
            .to_string_lossy()
            .starts_with(STAGE_PREFIX)
        {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

fn write_manifest(state: &AppState) {
    let body = serde_json::json!({
        "version":VERSION,
        "codex":size_of(&root(state).join(filename())),
        "host":size_of(&root(state).join(host_filename())),
    });
    if std::fs::write(manifest_path(state), body.to_string()).is_err() {
        tracing::warn!("cannot write the managed Codex install manifest");
    }
}

#[derive(Clone, Copy)]
enum Piece {
    Codex,
    Host,
}

/// Install or repair the managed runtime. Concurrent callers queue and the later ones find it complete.
pub async fn install(state: &AppState) -> Result<(), AppError> {
    let spec = artifact().ok_or_else(|| {
        AppError::bad_request("Use the official Codex installer on this platform.")
    })?;
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(240))
        .build()
        .map_err(|_| install_error())?;
    install_with(state, |piece, stage| {
        let client = client.clone();
        async move {
            match piece {
                Piece::Codex => fetch(&client, &stage, spec.part(), filename()).await,
                Piece::Host => fetch(&client, &stage, spec.host, host_filename()).await,
            }
        }
    })
    .await
}

/// Core of install/repair; `get` downloads one verified piece into a staging directory.
async fn install_with<F, Fut>(state: &AppState, get: F) -> Result<(), AppError>
where
    F: Fn(Piece, PathBuf) -> Fut,
    Fut: std::future::Future<Output = Result<PathBuf, AppError>>,
{
    let _install = INSTALL.lock().await;
    let destination = root(state);
    tokio::fs::create_dir_all(&destination)
        .await
        .map_err(|_| install_error())?;
    discard_if_damaged(state, filename(), "codex");
    discard_if_damaged(state, host_filename(), "host");
    if complete(state) {
        return Ok(());
    }
    clear_stale_stages(&destination);
    let stage = tempfile::Builder::new()
        .prefix(STAGE_PREFIX)
        .tempdir_in(&destination)
        .map_err(|_| install_error())?;
    if path(state).is_none() {
        let candidate = get(Piece::Codex, stage.path().to_path_buf()).await?;
        let mut rpc = process::Rpc::spawn(
            &candidate,
            &["app-server"],
            stage.path(),
            &[("CODEX_HOME", stage.path())],
        )?;
        tokio::time::timeout(Duration::from_secs(15), runtime::initialize_codex(&mut rpc))
            .await
            .map_err(|_| AppError::bad_request("The downloaded runtime did not respond."))??;
        rpc.stop().await;
        tokio::fs::rename(&candidate, destination.join(filename()))
            .await
            .map_err(|_| install_error())?;
    }
    // Codex looks for this executable next to itself when it runs tools.
    if host_path(state).is_none() {
        let host = get(Piece::Host, stage.path().to_path_buf()).await?;
        tokio::fs::rename(&host, destination.join(host_filename()))
            .await
            .map_err(|_| install_error())?;
    }
    write_manifest(state);
    Ok(())
}

/// Repair like `ensure_tools`, but a remaining problem becomes an error naming the version and path.
pub async fn require_tools(state: &AppState, executable: &Path) -> Result<(), AppError> {
    match ensure_tools(state, executable).await {
        Some(message) => Err(AppError::bad_request(message)),
        None => Ok(()),
    }
}

/// Repair a partial managed install, then report the remaining tools problem (None when tools work).
/// Other executables (a user-selected Codex) are only inspected, never modified.
pub async fn ensure_tools(state: &AppState, executable: &Path) -> Option<String> {
    let managed = root(state).join(filename()) == executable;
    if !managed || !available() {
        return tools_issue(executable).await;
    }
    // install() is a cheap no-op when complete, and it also catches files whose size changed.
    match tokio::time::timeout(Duration::from_secs(600), install(state)).await {
        Ok(Ok(())) => tracing::debug!("managed Codex runtime verified"),
        Ok(Err(error)) => tracing::warn!(error = %error.message, "managed Codex repair failed"),
        Err(_) => tracing::warn!("managed Codex repair timed out"),
    }
    tools_issue(executable).await
}

/// Download one pinned archive, verify size and digest, and extract its executable into `stage`.
async fn fetch(
    client: &reqwest::Client,
    stage: &Path,
    part: Part,
    name: &'static str,
) -> Result<PathBuf, AppError> {
    let archive = stage.join(format!("{name}.tar.gz"));
    let mut response = client
        .get(format!("{RELEASE}/{}.tar.gz", part.entry))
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
        if size > part.bytes {
            return Err(AppError::bad_request(
                "The download exceeds the pinned release size.",
            ));
        }
        hash.update(&chunk);
        file.write_all(&chunk).await.map_err(|_| install_error())?;
    }
    file.flush().await.map_err(|_| install_error())?;
    drop(file);
    if size != part.bytes || hex::encode(hash.finalize()) != part.digest {
        return Err(AppError::bad_request(
            "The download does not match the pinned Codex release digest.",
        ));
    }
    let candidate = stage.join(name);
    let binary = candidate.clone();
    tokio::task::spawn_blocking(move || extract(&archive, &binary, part.entry))
        .await
        .map_err(|_| install_error())?
        .map_err(|_| install_error())?;
    Ok(candidate)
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

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn write(path: &Path, body: &str, mode: u32) {
        std::fs::write(path, body).expect("write fixture");
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).expect("chmod");
    }

    fn fake_codex(dir: &Path) -> PathBuf {
        let codex = dir.join("codex");
        write(&codex, "#!/bin/sh\necho codex-cli 0.174.0\n", 0o755);
        codex
    }

    #[tokio::test]
    async fn host_present_means_tools_available() {
        let dir = tempfile::tempdir().expect("tmp");
        let codex = fake_codex(dir.path());
        write(&dir.path().join(host_filename()), "#!/bin/sh\n", 0o755);
        assert_eq!(tools_issue(&codex).await, None);
    }

    #[tokio::test]
    async fn host_missing_names_version_and_path() {
        let dir = tempfile::tempdir().expect("tmp");
        let codex = fake_codex(dir.path());
        let message = tools_issue(&codex).await.expect("issue");
        assert!(message.contains("0.174.0"), "{message}");
        assert!(message.contains(host_filename()), "{message}");
        let leaf = dir.path().file_name().expect("leaf").to_string_lossy();
        assert!(message.contains(&*leaf), "{message}");
        assert!(message.contains("Chat still works"), "{message}");
        // A host that cannot be executed counts as missing.
        write(&dir.path().join(host_filename()), "#!/bin/sh\n", 0o644);
        assert!(tools_issue(&codex).await.is_some());
        // An empty host (truncated download) also counts as missing.
        write(&dir.path().join(host_filename()), "", 0o755);
        assert!(tools_issue(&codex).await.is_some());
    }

    fn state_in(dir: &Path) -> AppState {
        AppState::new(dir.to_path_buf()).expect("state")
    }

    #[test]
    fn damaged_files_are_discarded_and_good_ones_kept() {
        let dir = tempfile::tempdir().expect("tmp");
        let state = state_in(dir.path());
        let root = root(&state);
        std::fs::create_dir_all(&root).expect("root");
        write(&root.join(filename()), "#!/bin/sh\necho ok\n", 0o755);
        write(&root.join(host_filename()), "", 0o755);
        assert!(!complete(&state));
        discard_if_damaged(&state, host_filename(), "host");
        assert!(!root.join(host_filename()).exists(), "empty host removed");
        discard_if_damaged(&state, filename(), "codex");
        assert!(root.join(filename()).exists(), "good codex kept");
        // A recorded size that no longer matches means a truncated or replaced file.
        std::fs::write(manifest_path(&state), r#"{"codex":1}"#).expect("manifest");
        discard_if_damaged(&state, filename(), "codex");
        assert!(!root.join(filename()).exists(), "mismatched codex removed");
    }

    #[test]
    fn complete_needs_both_executables() {
        let dir = tempfile::tempdir().expect("tmp");
        let state = state_in(dir.path());
        let root = root(&state);
        std::fs::create_dir_all(&root).expect("root");
        write(&root.join(filename()), "x", 0o755);
        assert!(!complete(&state));
        write(&root.join(host_filename()), "x", 0o755);
        assert!(complete(&state));
        write(&root.join(host_filename()), "x", 0o644);
        assert!(!complete(&state));
    }

    #[test]
    fn interrupted_install_stages_are_cleared() {
        let dir = tempfile::tempdir().expect("tmp");
        std::fs::create_dir_all(dir.path().join("stage-abc")).expect("stage");
        std::fs::write(dir.path().join("stage-abc/part"), "x").expect("part");
        write(&dir.path().join("codex"), "x", 0o755);
        clear_stale_stages(dir.path());
        assert!(!dir.path().join("stage-abc").exists());
        assert!(dir.path().join("codex").exists());
    }

    #[tokio::test]
    async fn foreign_executable_is_never_repaired() {
        let dir = tempfile::tempdir().expect("tmp");
        let state = state_in(&dir.path().join("data"));
        let codex = fake_codex(dir.path());
        let issue = ensure_tools(&state, &codex).await.expect("issue");
        assert!(issue.contains("not found"), "{issue}");
        assert!(!dir.path().join(host_filename()).exists());
    }

    #[tokio::test]
    async fn concurrent_repairs_download_once_and_leave_no_partial_file() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let dir = tempfile::tempdir().expect("tmp");
        let state = state_in(dir.path());
        let root = root(&state);
        std::fs::create_dir_all(&root).expect("root");
        write(&root.join(filename()), "#!/bin/sh\necho ok\n", 0o755);
        let downloads = AtomicUsize::new(0);
        let get = |piece: Piece, stage: PathBuf| {
            let downloads = &downloads;
            async move {
                assert!(matches!(piece, Piece::Host), "codex is already installed");
                downloads.fetch_add(1, Ordering::SeqCst);
                tokio::time::sleep(Duration::from_millis(150)).await;
                let host = stage.join(host_filename());
                write(&host, "#!/bin/sh\necho host\n", 0o755);
                Ok(host)
            }
        };
        let (a, b) = tokio::join!(install_with(&state, get), install_with(&state, get));
        a.expect("first caller");
        b.expect("second caller");
        assert_eq!(downloads.load(Ordering::SeqCst), 1);
        assert!(complete(&state));
        let codex = root.join(filename());
        assert_eq!(tools_issue(&codex).await, None);
        let mut names: Vec<String> = std::fs::read_dir(&root)
            .expect("list")
            .map(|e| e.expect("entry").file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        let mut expected = vec![filename(), host_filename(), "install.json"];
        expected.sort();
        assert_eq!(names, expected, "no stage or partial files remain");
    }

    #[tokio::test]
    async fn failed_repair_returns_error_naming_version_and_path() {
        let dir = tempfile::tempdir().expect("tmp");
        let state = state_in(dir.path());
        let codex = fake_codex(dir.path());
        // Not the managed location, so nothing is downloaded and the issue is reported as an error.
        let error = require_tools(&state, &codex)
            .await
            .expect_err("unavailable");
        assert!(error.message.contains("0.174.0"), "{}", error.message);
        assert!(error.message.contains(host_filename()), "{}", error.message);
    }

    /// A fake Codex that answers the `initialize` handshake used to vet a download.
    const FAKE_CODEX: &str =
        "#!/bin/sh\nread l\necho '{\"id\":1,\"result\":{}}'\nread l\nsleep 1\n";

    async fn fixture_get(piece: Piece, stage: PathBuf) -> Result<PathBuf, AppError> {
        let (name, body) = match piece {
            Piece::Codex => (filename(), FAKE_CODEX),
            Piece::Host => (host_filename(), "#!/bin/sh\necho host\n"),
        };
        let file = stage.join(name);
        write(&file, body, 0o755);
        Ok(file)
    }

    #[tokio::test]
    async fn fresh_install_in_an_empty_data_dir_installs_both_and_survives_restart() {
        let dir = tempfile::tempdir().expect("tmp");
        let state = state_in(dir.path());
        assert!(!started(&state) && !complete(&state));
        install_with(&state, fixture_get)
            .await
            .expect("fresh install");
        assert!(complete(&state));
        // "Restart": a second run with a failing downloader must be a no-op on a complete install.
        let offline = |_: Piece, _: PathBuf| async { Err(AppError::bad_request("offline")) };
        install_with(&state, offline)
            .await
            .expect("complete install needs no network");
        assert_eq!(tools_issue(&root(&state).join(filename())).await, None);
    }

    #[tokio::test]
    async fn corrupted_host_is_replaced_and_a_good_codex_is_kept() {
        let dir = tempfile::tempdir().expect("tmp");
        let state = state_in(dir.path());
        install_with(&state, fixture_get).await.expect("install");
        let codex_before = std::fs::read(root(&state).join(filename())).expect("codex");
        // Truncated host: the size no longer matches the manifest, so it is discarded and fetched again.
        write(&root(&state).join(host_filename()), "#!/bin", 0o755);
        assert!(
            host_path(&state).is_some(),
            "still looks usable by mode alone"
        );
        install_with(&state, fixture_get).await.expect("repair");
        assert_eq!(
            std::fs::read(root(&state).join(filename())).expect("codex"),
            codex_before
        );
        assert_eq!(
            std::fs::read_to_string(root(&state).join(host_filename())).expect("host"),
            "#!/bin/sh\necho host\n"
        );
    }

    #[tokio::test]
    async fn failed_host_download_leaves_chat_runtime_and_no_stage_directory() {
        let dir = tempfile::tempdir().expect("tmp");
        let state = state_in(dir.path());
        let get = |piece: Piece, stage: PathBuf| async move {
            match piece {
                Piece::Codex => fixture_get(piece, stage).await,
                Piece::Host => Err(AppError::bad_request("host download failed")),
            }
        };
        install_with(&state, get).await.expect_err("host fails");
        assert!(path(&state).is_some() && host_path(&state).is_none());
        let stages = std::fs::read_dir(root(&state))
            .expect("list")
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().starts_with(STAGE_PREFIX))
            .count();
        assert_eq!(stages, 0, "stage directory removed on failure");
        // Next attempt completes it.
        install_with(&state, fixture_get).await.expect("retry");
        assert!(complete(&state));
    }

    #[test]
    fn version_change_uses_a_new_directory_and_pinned_artifacts_match_the_architecture() {
        let dir = tempfile::tempdir().expect("tmp");
        let state = state_in(dir.path());
        assert_eq!(
            root(&state).file_name().and_then(|n| n.to_str()),
            Some(VERSION)
        );
        let Some(spec) = artifact() else { return };
        let arch = match std::env::consts::ARCH {
            "aarch64" => "aarch64",
            _ => "x86_64",
        };
        for entry in [spec.entry, spec.host.entry] {
            assert!(entry.contains(arch), "{entry} must match {arch}");
        }
        for digest in [spec.digest, spec.host.digest] {
            assert_eq!(digest.len(), 64);
        }
    }

    #[test]
    fn home_directory_is_redacted_in_paths() {
        let Some(home) = std::env::var_os("HOME") else {
            return;
        };
        let shown = redact_path(&PathBuf::from(&home).join("x").join("codex"));
        assert_eq!(shown, "~/x/codex");
    }

    #[test]
    fn relative_data_dir_becomes_absolute() {
        let name = format!("relative-data-{}", uuid::Uuid::new_v4());
        let state = AppState::new(PathBuf::from(&name)).expect("state");
        let installed = root(&state);
        let _ = std::fs::remove_dir_all(&name);
        assert!(state.data_dir.is_absolute());
        assert!(installed.is_absolute(), "{}", installed.display());
        assert!(installed.ends_with(format!("agent-tools/codex/{VERSION}")));
    }
}
